/**
 * 干净运行时存储格式（Album.starred）的读写 adapter + 形状校验
 * 只认干净格式、不含任何 legacy 知识；MMKV 实例由调用方经 getOrCreateMMKV 提供
 * 读先 getString 再解析以区分 missing 与损坏；写失败（序列化/set）向上抛，不吞用户资产
 */
import { isNonEmptyString, isRecord } from '@/utils/guards';
import { safeParse } from '@/utils/json';

import type { StarredAlbumItem } from './types';

/** 收藏专辑 store */
export const STARRED_ALBUM_STORE_ID = 'Album.starred';
/** store 内 JSON 数据键 */
export const STARRED_ALBUM_DATA_KEY = 'data';

/** store 读取分类：区分从未写过、有效、存在但损坏 */
export type StarredAlbumStorageRead<T> =
    | { status: 'missing' }
    | { status: 'valid'; value: T; raw: string }
    | { status: 'corrupt'; raw: string };

/** 读侧只依赖 getString；真实 MMKV 结构上满足 */
export interface MmkvReader {
    getString(key: string): string | undefined;
}

/** 写侧只依赖 set/remove；真实 MMKV 结构上满足 */
export interface MmkvWriter {
    set(key: string, value: string): void;
    remove(key: string): void;
}

/** 读 + 分类；先 getString 才能区分 missing 与解析失败，不用会吞错的 getObject */
function readClassified<T>(
    mmkv: MmkvReader,
    key: string,
    validate: (value: unknown) => value is T,
): StarredAlbumStorageRead<T> {
    const raw = mmkv.getString(key);
    if (raw === undefined) {
        return { status: 'missing' };
    }
    const parsed = safeParse<unknown>(raw);
    if (parsed === undefined || !validate(parsed)) {
        return { status: 'corrupt', raw };
    }
    return { status: 'valid', value: parsed, raw };
}

/** 读 Starred 专辑快照 */
export function readStarredAlbums(
    mmkv: MmkvReader,
): StarredAlbumStorageRead<StarredAlbumItem[]> {
    return readClassified(mmkv, STARRED_ALBUM_DATA_KEY, isStarredAlbumArray);
}

/** 写 Starred 专辑快照；序列化失败或 set 抛错都向上冒泡，不吞用户资产写失败 */
export function writeStarredAlbums(
    mmkv: MmkvWriter,
    snapshots: readonly StarredAlbumItem[],
): void {
    mmkv.set(STARRED_ALBUM_DATA_KEY, JSON.stringify(snapshots));
}

// —— 形状校验（不合期望形状即 corrupt）——

function isStarredAlbum(value: unknown): value is StarredAlbumItem {
    return (
        isRecord(value) &&
        isNonEmptyString(value.platform) &&
        isNonEmptyString(value.id)
    );
}
function isStarredAlbumArray(value: unknown): value is StarredAlbumItem[] {
    return Array.isArray(value) && value.every(isStarredAlbum);
}
