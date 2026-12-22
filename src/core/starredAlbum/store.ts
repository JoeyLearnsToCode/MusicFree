/**
 * 收藏专辑的 client state（jotai）
 * StarredAlbumItem（命令式）经 setter 整表替换，React 侧订阅；变更一律新数组/新值，不原地 mutate
 */
import { atom } from 'jotai';

import { atomStore } from '@/utils/atomStore';

import type { StarredAlbumItem, StarredAlbumStatus } from './types';

/** 收藏专辑快照列表 */
export const starredAlbumsAtom = atom<readonly StarredAlbumItem[]>([]);
/** 成员键集，供 O(1) 响应式 isAlbumStarred */
export const starredAlbumKeysAtom = atom<ReadonlySet<string>>(
    new Set<string>(),
);
/** 存储健康状态 */
export const starredAlbumStatusAtom = atom<StarredAlbumStatus>('ready');

export function getStarredAlbums(): readonly StarredAlbumItem[] {
    return atomStore.get(starredAlbumsAtom);
}

export function setStarredAlbums(next: readonly StarredAlbumItem[]): void {
    atomStore.set(starredAlbumsAtom, next);
}

export function setStarredAlbumKeys(next: ReadonlySet<string>): void {
    atomStore.set(starredAlbumKeysAtom, next);
}

export function setStarredAlbumStatus(next: StarredAlbumStatus): void {
    atomStore.set(starredAlbumStatusAtom, next);
}
