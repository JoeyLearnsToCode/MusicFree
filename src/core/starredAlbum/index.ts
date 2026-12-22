/**
 * 收藏专辑聚合：IStarredAlbum 的运行时
 * #albums 是命令侧的内存镜像；store atoms 是发布给 React 的响应式读模型
 * 写入经串行链、MMKV 成功才发布；setup 恒 resolve，迁移失败或数据损坏都进 degraded 只读
 */
import { getOrCreateMMKV } from '@/infra/storage';
import { safeParse, safeStringify } from '@/utils/json';
import { isLocalPlatform, mediaKey } from '@/utils/media';

import { importLegacyStarredAlbums } from './legacyImport';
import {
    readStarredAlbums,
    STARRED_ALBUM_STORE_ID,
    writeStarredAlbums,
} from './storage';
import {
    getStarredAlbums as readPublishedAlbums,
    setStarredAlbumKeys,
    setStarredAlbums,
    setStarredAlbumStatus,
} from './store';
import { StarredAlbumErrorCode } from './types';

import type {
    IStarredAlbum,
    IStarredAlbumTransfer,
    StarredAlbumItem,
    StarredAlbumDeps,
    StarredAlbumOperationError,
    StarredAlbumRestoreMode,
    StarredAlbumRestoreResult,
    StarredAlbumStatus,
    StarredAlbumTransferItem,
} from './types';
import type { IErrorLog } from '@/core/errorLog';
import type { AlbumItemBase, DeepReadonly, MediaRef } from '@/types';
import type { MMKV } from 'react-native-mmkv';

const noop = (): void => {};

/** 构造带稳定 code 的领域错误，供 IStarredAlbum 命令 reject */
function operationError(
    code: StarredAlbumErrorCode,
    message?: string,
): StarredAlbumOperationError {
    return Object.assign(new Error(message ?? code), {
        code,
    }) as StarredAlbumOperationError;
}

/** 递归冻结已发布快照：收藏存任意插件对象，冻结后命令侧与发布侧共享引用也不会被外部原地改动 */
function deepFreeze<T>(value: T): T {
    if (
        typeof value === 'object' &&
        value !== null &&
        !Object.isFrozen(value)
    ) {
        Object.freeze(value);
        for (const key of Object.keys(value)) {
            deepFreeze((value as Record<string, unknown>)[key]);
        }
    }
    return value;
}

/** starred 列表的 platform+id 键集，供 O(1) isAlbumStarred 与 starredAlbumKeysAtom 发布 */
function starredAlbumKeysOf(
    list: readonly StarredAlbumItem[],
): ReadonlySet<string> {
    return new Set(list.map(p => mediaKey(p)));
}

/** 校验 + 深拷贝收藏输入为自有快照；不可序列化、缺 platform·id、本地平台或详情态返回 null（数字 id 归一为字符串） */
function coerceStarred(item: AlbumItemBase): StarredAlbumItem | null {
    const copy = safeParse<Record<string, unknown>>(safeStringify(item));
    if (!copy || typeof copy !== 'object' || Array.isArray(copy)) {
        return null;
    }
    if (
        typeof copy.platform !== 'string' ||
        copy.platform.length === 0 ||
        isLocalPlatform(copy.platform)
    ) {
        return null;
    }
    const id = copy.id;
    if (typeof id === 'number' && Number.isFinite(id)) {
        copy.id = String(id);
    } else if (typeof id !== 'string' || id.length === 0) {
        return null;
    }
    // 收藏只存 head：详情态曲目列表由插件详情页惰性拉取
    delete copy.musicList;
    return copy as unknown as StarredAlbumItem;
}

export class StarredAlbum implements IStarredAlbum, IStarredAlbumTransfer {
    readonly #errorLog: IErrorLog;
    /** 本次 setup / 恢复期间记下的本地数据问题，flush 时合成一条记录 */
    #localDataIssues: string[] = [];
    readonly #store: MMKV = getOrCreateMMKV(STARRED_ALBUM_STORE_ID);
    #status: StarredAlbumStatus = 'ready';
    /** 常驻收藏快照 + O(1) 成员键；setup eager 载 */
    #albums: readonly StarredAlbumItem[] = [];
    #albumKeys: ReadonlySet<string> = new Set<string>();
    /** 存储损坏：isAlbumStarred 退 false、写命令 reject，护住可恢复 raw */
    #corrupt = false;
    /** 写入串行链：命令依次落盘，杜绝并发读改写竞态 */
    #chain: Promise<unknown> = Promise.resolve();
    /** setup 记忆化：真正初始化只跑一次，后续调用复用同一 Promise */
    #setupPromise?: Promise<void>;

    constructor(deps: StarredAlbumDeps) {
        this.#errorLog = deps.errorLog;
    }

    /** 幂等启动：只初始化一次、恒 resolve；迁移失败或数据损坏 → degraded 只读，不发布半态 */
    setup(): Promise<void> {
        this.#setupPromise ??= this.#runSetup();
        return this.#setupPromise;
    }

    #runSetup(): Promise<void> {
        try {
            importLegacyStarredAlbums();
        } catch (error) {
            // 迁移失败：版本没 bump、下次重放；此次禁写以防重放覆盖用户新数据
            this.#noteLocalDataIssue(
                'legacy 收藏专辑迁移中止，本次只读',
                error,
            );
            this.#degrade();
        }
        if (this.#status === 'ready') {
            try {
                this.#loadStarred();
            } catch (error) {
                this.#corrupt = true;
                this.#noteLocalDataIssue('收藏专辑装载抛错，按损坏只读', error);
                this.#degrade();
            }
        }
        this.#flushLocalDataIssues();
        return Promise.resolve();
    }

    /** 记下一条本地数据问题，等 #flushLocalDataIssues 合成一条错误记录 */
    #noteLocalDataIssue(message: string, cause?: unknown): void {
        const detail =
            cause instanceof Error && cause.message
                ? `${message}（${cause.message}）`
                : message;
        this.#localDataIssues.push(detail);
    }

    /** 把本次记下的本地数据问题合成一条进错误日志，不弹提示（用户能在「关于 → 错误日志」看到） */
    #flushLocalDataIssues(): void {
        if (this.#localDataIssues.length === 0) {
            return;
        }
        const error = new Error(this.#localDataIssues.join('；'));
        error.name = 'LocalDataDegraded';
        this.#localDataIssues = [];
        this.#errorLog.capture({ source: 'localData', error });
    }

    /** eager 载收藏快照；损坏或读盘异常则空集合 + 标记，护住可恢复 raw */
    #loadStarred(): void {
        const read = readStarredAlbums(this.#store);
        if (read.status === 'corrupt') {
            this.#noteLocalDataIssue('收藏专辑数据损坏，未发布');
            this.#corrupt = true;
            this.#degrade();
            return;
        }
        const list = read.status === 'valid' ? read.value : [];
        // 语义校验：本地平台不该出现在收藏、身份不得重复；违反视为损坏
        if (hasStarredViolation(list)) {
            this.#noteLocalDataIssue('收藏专辑数据含违规项，未发布');
            this.#corrupt = true;
            this.#degrade();
            return;
        }
        this.#setStarred(list);
    }

    /** 降级为只读并发布空快照，护住盘上可恢复 raw */
    #degrade(): void {
        this.#status = 'degraded';
        this.#albums = [];
        this.#albumKeys = new Set<string>();
        setStarredAlbumStatus(this.#status);
        setStarredAlbums(this.#albums);
        setStarredAlbumKeys(this.#albumKeys);
    }

    getStatus(): StarredAlbumStatus {
        return this.#status;
    }

    getStarredAlbums(): readonly StarredAlbumItem[] {
        return readPublishedAlbums();
    }

    isAlbumStarred(ref: MediaRef): boolean {
        return this.#albumKeys.has(mediaKey(ref));
    }

    starAlbum(item: AlbumItemBase): Promise<boolean> {
        return this.#enqueue(() => {
            this.#assertWritable();
            const clean = coerceStarred(item);
            if (!clean) {
                throw operationError(StarredAlbumErrorCode.InvalidInput);
            }
            const key = mediaKey(clean);
            const index = this.#albums.findIndex(p => mediaKey(p) === key);
            if (index >= 0) {
                // 已收藏：替换快照、保留原位置；不算新增
                const next = this.#albums.slice();
                next[index] = clean;
                this.#commitStarred(next);
                return false;
            }
            // 新收藏置顶（newest-first，对齐 legacy）
            this.#commitStarred([clean, ...this.#albums]);
            return true;
        });
    }

    unstarAlbum(ref: MediaRef): Promise<boolean> {
        return this.#enqueue(() => {
            this.#assertWritable();
            const key = mediaKey(ref);
            const next = this.#albums.filter(p => mediaKey(p) !== key);
            if (next.length === this.#albums.length) {
                return false;
            }
            this.#commitStarred(next);
            return true;
        });
    }

    // —— 备份传输 ——

    /** 一致快照全部收藏专辑（已 deepFrozen、不可变），供 core/backup 备份 */
    snapshotStarredAlbums(): Promise<readonly StarredAlbumItem[]> {
        return this.#enqueue(() => {
            if (this.#status === 'degraded' || this.#corrupt) {
                throw operationError(StarredAlbumErrorCode.StorageDegraded);
            }
            return this.#albums;
        });
    }

    /**
     * 恢复收藏专辑到本机（单 store 一次原子写）
     * append：合入尚未收藏的项、前插；overwrite：整体替换（可修复存储损坏）
     */
    restoreStarredAlbums(
        inputs: readonly DeepReadonly<StarredAlbumTransferItem>[],
        mode: StarredAlbumRestoreMode,
    ): Promise<StarredAlbumRestoreResult> {
        return this.#enqueue(() => this.#restoreStarred(inputs, mode));
    }

    // —— 私有 ——

    /** 串行执行写命令：等前一条落定再跑，rejected 不断链 */
    #enqueue<T>(op: () => T | Promise<T>): Promise<T> {
        const result = this.#chain.then(op, op);
        this.#chain = result.then(noop, noop);
        return result;
    }

    /** 写前置：模块 degraded 或数据损坏都以 StorageDegraded reject */
    #assertWritable(): void {
        if (this.#status === 'degraded' || this.#corrupt) {
            throw operationError(StarredAlbumErrorCode.StorageDegraded);
        }
    }

    /** 恢复：逐项基本校验（非法→跳过计数）、按 (platform,id) 去重，append 前插 / overwrite 替换 */
    #restoreStarred(
        inputs: readonly DeepReadonly<StarredAlbumTransferItem>[],
        mode: StarredAlbumRestoreMode,
    ): StarredAlbumRestoreResult {
        // append 合并进现有 → 还需可信的底（损坏则拒），overwrite 整体替换可容忍损坏
        if (mode === 'append') {
            this.#assertWritable();
        }
        const result: StarredAlbumRestoreResult = {
            starredAdded: 0,
            starredSkipped: 0,
        };
        const seen = new Set<string>();
        if (mode === 'append') {
            for (const p of this.#albums) {
                seen.add(mediaKey(p));
            }
        }
        const added: StarredAlbumItem[] = [];
        for (const input of inputs) {
            const clean = coerceStarred(input as AlbumItemBase);
            if (!clean) {
                result.starredSkipped += 1;
                continue;
            }
            const key = mediaKey(clean);
            if (seen.has(key)) {
                // append 下已收藏，或输入批内重复：跳过（护住键唯一的不变量）
                result.starredSkipped += 1;
                continue;
            }
            seen.add(key);
            added.push(clean);
        }
        result.starredAdded = added.length;
        // append 且无新增：纯 no-op，免无谓写盘/发布
        if (mode === 'append' && added.length === 0) {
            return result;
        }
        const next = mode === 'append' ? [...added, ...this.#albums] : added;
        this.#commitStarred(next);
        // overwrite 重写 store 即修复其损坏
        this.#corrupt = false;
        this.#status = 'ready';
        setStarredAlbumStatus(this.#status);
        return result;
    }

    /** 写 starred → 更新镜像 + 发布；写盘失败以 PersistenceFailed reject */
    #commitStarred(next: readonly StarredAlbumItem[]): void {
        try {
            writeStarredAlbums(this.#store, next);
        } catch {
            throw operationError(StarredAlbumErrorCode.PersistenceFailed);
        }
        this.#setStarred(next);
    }

    #setStarred(next: readonly StarredAlbumItem[]): void {
        // 冻结发布快照：命令侧与 atom 共享引用也不会被外部原地改动；keys 另发独立 Set
        const frozen = deepFreeze(next);
        this.#albums = frozen;
        this.#albumKeys = starredAlbumKeysOf(frozen);
        setStarredAlbums(frozen);
        setStarredAlbumKeys(new Set(this.#albumKeys));
    }
}

/** starred 语义违规：含本地平台项（应属 Local 域），或身份（platform+id）重复 */
function hasStarredViolation(list: readonly StarredAlbumItem[]): boolean {
    const seen = new Set<string>();
    for (const p of list) {
        if (isLocalPlatform(p.platform)) {
            return true;
        }
        const key = mediaKey(p);
        if (seen.has(key)) {
            return true;
        }
        seen.add(key);
    }
    return false;
}

/** 裸对象 live-binding；UX / core 通过此对象读写，由 app/container 装配 */
export let starredAlbum: IStarredAlbum;

/** 仅供 app/container 调用：装配 starredAlbum 单例 */
export function provideStarredAlbum(instance: IStarredAlbum): void {
    starredAlbum = instance;
}

export {
    useIsAlbumStarred,
    useStarredAlbums,
    useStarredAlbumStatus,
} from './hooks';
export { StarredAlbumErrorCode } from './types';
export type {
    IStarredAlbum,
    IStarredAlbumTransfer,
    StarredAlbumItem,
    StarredAlbumDeps,
    StarredAlbumOperationError,
    StarredAlbumRestoreMode,
    StarredAlbumRestoreResult,
    StarredAlbumStatus,
    StarredAlbumTransferItem,
} from './types';
