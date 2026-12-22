import { isFiniteNumber, isNonEmptyString, isRecord } from '@/utils/guards';
import { isLocalPlatform } from '@/utils/media';

import type { StarredAlbumItem } from '@/core/starredAlbum';

/** 是否为有 platform + id 的合法媒体引用 */
function hasMediaIdentity(item: unknown): boolean {
    return (
        isRecord(item) &&
        isNonEmptyString(item.platform) &&
        isNonEmptyString(item.id)
    );
}

/**
 * 规范化收藏专辑头（AlbumItemBase）的 App 已知字段；插件扩展字段原样保留
 * 数字 id → 字符串；旧拼写 createAt → canonical createdAt；coverImg → artwork（仅 artwork 缺失时补）
 * 收藏只存 head，musicList 一律剥离（详情态曲目由插件详情页惰性拉取）
 */
function normalizeAlbumHead(rec: Record<string, unknown>): void {
    if (isFiniteNumber(rec.id)) {
        rec.id = String(rec.id);
    }
    if (!isFiniteNumber(rec.createdAt)) {
        if (isFiniteNumber(rec.createAt)) {
            rec.createdAt = rec.createAt;
        } else {
            delete rec.createdAt;
        }
    }
    if (typeof rec.artwork !== 'string' && typeof rec.coverImg === 'string') {
        rec.artwork = rec.coverImg;
    }
    delete rec.coverImg;
    for (const field of ['title', 'artist', 'artwork', 'description', 'date']) {
        if (typeof rec[field] !== 'string') {
            delete rec[field];
        }
    }
    if (!isFiniteNumber(rec.worksNum)) {
        delete rec.worksNum;
    }
    delete rec.musicList;
}

/**
 * 归一 starredAlbums：数组内逐项规范收藏专辑头；缺 platform + id 或属本地平台的条目丢弃并计数
 * 去重仍交端口
 */
export function normalizeStarredAlbums(
    raw: unknown,
): { albums: readonly StarredAlbumItem[]; invalid: number } | undefined {
    if (!Array.isArray(raw)) {
        return undefined;
    }
    const albums: Record<string, unknown>[] = [];
    for (const item of raw) {
        if (!isRecord(item)) {
            continue;
        }
        normalizeAlbumHead(item);
        if (
            hasMediaIdentity(item) &&
            !isLocalPlatform(item.platform as string)
        ) {
            albums.push(item);
        }
    }
    return {
        albums: albums as unknown as readonly StarredAlbumItem[],
        invalid: raw.length - albums.length,
    };
}
