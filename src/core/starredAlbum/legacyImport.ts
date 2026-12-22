/**
 * 0.x 收藏专辑的一次性迁移：读 LocalSheet.starred-albums/data 导入干净 Album.starred
 * 独立成模块，业务主类只留一行调用；完成标记落在新 store，迁移失败不 bump、下次启动重放
 */
import {
    getOrCreateMMKV,
    getStoreVersion,
    setStoreVersion,
} from '@/infra/storage';
import { isFiniteNumber, isNonEmptyString, isRecord } from '@/utils/guards';
import { safeParse, safeStringify } from '@/utils/json';
import { isLocalPlatform, mediaKey } from '@/utils/media';

import {
    STARRED_ALBUM_DATA_KEY,
    STARRED_ALBUM_STORE_ID,
    writeStarredAlbums,
} from './storage';

import type { StarredAlbumItem } from './types';

/** legacy store id（wire 契约，禁止修改） */
const LEGACY_STORE_ID = 'LocalSheet.starred-albums';
/** 迁移完成标记存于新 store 的 $version；1 = 已导入 */
const MIGRATION_VERSION = 1;
/** 旧拼写 createAt → createdAt 的兼容目标键 */
const CREATED_AT_KEY = 'createdAt';

/**
 * 一次性导入：完成标记已写则直接返回；legacy 缺失写空清单；损坏或异常上抛（版本不 bump、下次重放）
 * 逐项校验 MediaRef 身份、丢弃本地平台、剥离 musicList、按 mediaKey 去重保首条
 */
export function importLegacyStarredAlbums(): void {
    const store = getOrCreateMMKV(STARRED_ALBUM_STORE_ID);
    if (getStoreVersion(store) >= MIGRATION_VERSION) {
        return;
    }
    const legacy = getOrCreateMMKV(LEGACY_STORE_ID);
    const raw = legacy.getString(STARRED_ALBUM_DATA_KEY);
    const albums = raw === undefined ? [] : decodeLegacyAlbums(raw);
    writeStarredAlbums(store, albums);
    setStoreVersion(store, MIGRATION_VERSION);
}

/** 解码 legacy 数组为干净快照；raw 损坏（非数组）时上抛，让调用方下次重放而不写空覆盖 */
function decodeLegacyAlbums(raw: string): StarredAlbumItem[] {
    const parsed = safeParse<unknown>(raw);
    if (!Array.isArray(parsed)) {
        throw new Error('legacy 收藏专辑损坏：中止导入（保 legacy、下次重放）');
    }
    const seen = new Set<string>();
    const result: StarredAlbumItem[] = [];
    for (const entry of parsed) {
        const decoded = decodeLegacyEntry(entry);
        if (!decoded) {
            continue;
        }
        const key = mediaKey(decoded);
        if (seen.has(key)) {
            continue;
        }
        seen.add(key);
        result.push(decoded);
    }
    return result;
}

/** 解码单条：校验身份 + 深拷贝 + 归一字段；无效返回 undefined */
function decodeLegacyEntry(entry: unknown): StarredAlbumItem | undefined {
    if (!isRecord(entry)) {
        return undefined;
    }
    const platform = isNonEmptyString(entry.platform)
        ? entry.platform
        : undefined;
    const id = coerceId(entry.id);
    if (
        platform === undefined ||
        id === undefined ||
        isLocalPlatform(platform)
    ) {
        return undefined;
    }
    const text = safeStringify(entry);
    if (text === undefined) {
        return undefined;
    }
    const copy = safeParse<Record<string, unknown>>(text);
    if (!copy) {
        return undefined;
    }
    copy.platform = platform;
    copy.id = id;
    // 收藏只存 head：详情态曲目列表由插件详情页惰性拉取
    delete copy.musicList;
    // legacy 收藏用旧拼写 createAt，补齐 canonical createdAt（保留旧键，与插件入口归一一致）
    if (
        !isFiniteNumber(copy[CREATED_AT_KEY]) &&
        isFiniteNumber(copy.createAt)
    ) {
        copy[CREATED_AT_KEY] = copy.createAt;
    }
    return copy as unknown as StarredAlbumItem;
}

/** legacy id 规范：非空字符串直接用；有限数字转字符串；否则 undefined */
function coerceId(value: unknown): string | undefined {
    if (isNonEmptyString(value)) {
        return value;
    }
    if (isFiniteNumber(value)) {
        return String(value);
    }
    return undefined;
}
