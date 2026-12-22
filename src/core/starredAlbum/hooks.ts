/**
 * 收藏专辑模块的 React hook：只读，写入通过命令式 starredAlbum（IStarredAlbum）完成
 */
import { useAtomValue } from 'jotai';
import { selectAtom } from 'jotai/utils';
import { useMemo } from 'react';

import { mediaKey } from '@/utils/media';

import {
    starredAlbumKeysAtom,
    starredAlbumStatusAtom,
    starredAlbumsAtom,
} from './store';

import type { StarredAlbumItem, StarredAlbumStatus } from './types';
import type { MediaRef } from '@/types';

/** 收藏专辑列表，只读 */
export function useStarredAlbums(): readonly StarredAlbumItem[] {
    return useAtomValue(starredAlbumsAtom);
}

/** 收藏专辑存储健康状态 */
export function useStarredAlbumStatus(): StarredAlbumStatus {
    return useAtomValue(starredAlbumStatusAtom);
}

/** 专辑是否已收藏；只在该专辑收藏态翻转时重渲（按 mediaKey 派生，避免整表订阅的扇出） */
export function useIsAlbumStarred(ref: MediaRef): boolean {
    const key = mediaKey(ref);
    const selector = useMemo(
        () => selectAtom(starredAlbumKeysAtom, keys => keys.has(key)),
        [key],
    );
    return useAtomValue(selector);
}
