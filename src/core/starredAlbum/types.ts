import type { IErrorLog } from '@/core/errorLog';
import type { AlbumItemBase, DeepReadonly, MediaRef } from '@/types';

/** 收藏专辑快照：只存 head（不含 musicList 等详情态），递归只读 */
export type StarredAlbumItem = DeepReadonly<AlbumItemBase>;

/** 供 core/backup 使用的传输项；与存储/内存形态一致 */
export type StarredAlbumTransferItem = StarredAlbumItem;

/** 领域失败和持久化失败的稳定错误码，由 IStarredAlbum 异步命令通过 reject 暴露 */
export enum StarredAlbumErrorCode {
    InvalidInput = 'INVALID_INPUT',
    PersistenceFailed = 'PERSISTENCE_FAILED',
    /** 底层存储降级只读时，增量写命令以此 reject */
    StorageDegraded = 'STORAGE_DEGRADED',
}

export interface StarredAlbumOperationError extends Error {
    readonly code: StarredAlbumErrorCode;
}

/** 存储健康状态：corrupt 时只读，护住尚可恢复的 raw */
export type StarredAlbumStatus = 'ready' | 'degraded';

/**
 * 收藏专辑领域端口
 * 除非返回值明确表示幂等未变化，否则非法输入和 I/O 失败
 * 必须 reject 带 StarredAlbumErrorCode 的 StarredAlbumOperationError，不得静默忽略或发布未持久化状态
 */
export interface IStarredAlbum {
    /** 幂等启动：恒 resolve，绝不因数据问题 reject；损坏进 degraded 只读 */
    setup(): Promise<void>;
    getStatus(): StarredAlbumStatus;
    /** 返回递归只读快照，不泄漏内部引用 */
    getStarredAlbums(): readonly StarredAlbumItem[];
    isAlbumStarred(ref: MediaRef): boolean;
    /** 输入经深拷贝、剥离 musicList、丢弃本地平台；已收藏则替换快照并保留位置，返回是否新增 */
    starAlbum(item: AlbumItemBase): Promise<boolean>;
    /** 返回是否实际移除 */
    unstarAlbum(ref: MediaRef): Promise<boolean>;
}

/** append / overwrite 恢复模式；与歌单 starred 语义一致 */
export type StarredAlbumRestoreMode = 'append' | 'overwrite';

export interface StarredAlbumRestoreResult {
    /** 实际写入的收藏专辑数 */
    starredAdded: number;
    /** 因非法、append 下已收藏、或输入批内重复而跳过的数 */
    starredSkipped: number;
}

/**
 * 供 core/backup 使用的格式无关传输能力
 * core/backup 负责版本化 envelope、解析、文件和 WebDAV；本模块负责一致快照和原子恢复
 */
export interface IStarredAlbumTransfer {
    snapshotStarredAlbums(): Promise<readonly StarredAlbumItem[]>;
    restoreStarredAlbums(
        albums: readonly DeepReadonly<StarredAlbumTransferItem>[],
        mode: StarredAlbumRestoreMode,
    ): Promise<StarredAlbumRestoreResult>;
}

export interface StarredAlbumDeps {
    /** 启动装载 / 迁移时损坏或抛错的静默降级路径，只往这里留痕（不弹任何提示） */
    errorLog: IErrorLog;
}
