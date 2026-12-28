"""Closes joints between pieces that only touch: walls built from several boxes, a slope made of two plates.

Every point is rounded a little for the web. Two pieces whose edges lie on each other but have their points in different places come
apart by a fraction of a millimetre then, and a hairline shows. So points that lie together get exactly the same place, and an edge
that has somebody else's point on it gets a point there as well. Run by export_glb.py; can be tested alone."""
import collections

import numpy as np
from mathutils import kdtree

NEAR = .0003                                       # metres


def snap(items):
    """Points of all items that lie within NEAR of each other move to one place."""
    P = np.concatenate([i.V for i in items])
    tree = kdtree.KDTree(len(P))
    for k, p in enumerate(P):
        tree.insert(p, k)
    tree.balance()
    to = np.arange(len(P))
    for k, p in enumerate(P):
        if to[k] == k:
            for _, j, _ in tree.find_range(p, NEAR):
                if j > k and to[j] == j:
                    to[j] = k
    P, n = P[to], 0
    for i in items:
        i.V, n = P[n:n + len(i.V)].copy(), n + len(i.V)
    return np.unique(P, axis=0)


def points_on(E, P):
    """For every edge (a, b): the points that lie on it, not at its ends, as (how far along, point), in order."""
    out = {}
    for s in range(0, len(E), 256):
        a, d = E[s:s + 256, 0], E[s:s + 256, 1] - E[s:s + 256, 0]
        L2 = (d * d).sum(1)
        t = (d @ P.T - (a * d).sum(1)[:, None]) / L2[:, None]
        # distance of the point from the line, squared
        far = (P * P).sum(1)[None] - 2 * a @ P.T + (a * a).sum(1)[:, None] - t * t * L2[:, None]
        end = 2 * NEAR / np.sqrt(L2)[:, None]
        for i, j in zip(*np.nonzero((t > end) & (t < 1 - end) & (far < 4 * NEAR ** 2))):
            if np.linalg.norm(a[i] + d[i] * t[i, j] - P[j]) < NEAR:
                out.setdefault(s + int(i), []).append((float(t[i, j]), P[j]))
    return {k: sorted(v, key=lambda q: q[0]) for k, v in out.items()}


def stitch(items):
    """items have V (points), T (triangles), S (texture coordinates of the corners), MI (material of a triangle), open (of a point)."""
    P = snap(items)
    added = 0
    for it in items:
        c = it.V[it.T]
        E = np.stack([c, np.roll(c, -1, 1)], 2).reshape(-1, 2, 3)      # edge k runs from corner k to k + 1
        long_ = np.flatnonzero(np.linalg.norm(E[:, 1] - E[:, 0], axis=1) > .03)
        lo, hi = it.V.min(0) - .001, it.V.max(0) + .001
        near = P[((P >= lo) & (P <= hi)).all(1)]
        on = points_on(E[long_], near) if len(long_) and len(near) else {}
        if not on:
            continue
        on = {int(long_[k]): v for k, v in on.items()}
        V, extra, index = it.V, [], {}

        def put(p, n):
            """New point; one for every direction the faces look in, or the light would run round the corner."""
            k = (*p, *n)
            if k not in index:
                index[k] = len(V) + len(extra)
                extra.append(p)
            return index[k]
        T, S, MI, drop = [], [], [], []
        for i in sorted({k // 3 for k in on}):
            drop.append(i)
            n = np.cross(c[i, 1] - c[i, 0], c[i, 2] - c[i, 0])
            n = np.round(n / max(np.linalg.norm(n), 1e-15), 1) + 0.0
            # a corner: number of the point and its texture coordinate; every edge brings its points along
            todo = [([(int(it.T[i, k]), it.S[i, k]) for k in range(3)], [[(t, put(p, n)) for t, p in on.get(3 * i + k, ())] for k in range(3)])]
            while todo:
                q, e = todo.pop()
                k = max(range(3), key=lambda k: len(e[k]))
                if not e[k]:
                    T.append([x[0] for x in q])
                    S.append([x[1] for x in q])
                    MI.append(it.MI[i])
                    continue
                t, m = e[k][len(e[k]) // 2]
                a, b, o = q[k], q[(k + 1) % 3], q[(k + 2) % 3]
                x = (m, a[1] + (np.asarray(b[1]) - a[1]) * t)
                first = [(u / t, r) for u, r in e[k] if u < t]
                second = [((u - t) / (1 - t), r) for u, r in e[k] if u > t]
                todo.append(([a, x, o], [first, [], e[(k + 2) % 3]]))
                todo.append(([x, b, o], [second, e[(k + 1) % 3], []]))
        keep = np.setdiff1d(np.arange(len(it.T)), drop)
        added += len(T) - len(drop)
        it.V = np.concatenate([V, np.array(extra).reshape(-1, 3)])
        it.T = np.concatenate([it.T[keep], np.array(T, it.T.dtype)])
        it.S = np.concatenate([it.S[keep], np.array(S, it.S.dtype)])
        it.MI = np.concatenate([it.MI[keep], np.array(MI, it.MI.dtype)])
        it.open = np.concatenate([it.open, np.zeros(len(extra), bool)])
    return added


def weld(V, T, U, M, merge=True):
    """Joins points that share their place and the way they look, so walls in one plane become one surface with one light. Faces that
    lie back to back inside a wall are dropped: nobody can see them (so give a free-standing sheet a thickness, or it vanishes as well).
    merge=False: only that."""
    P = V[T]
    N = np.cross(P[:, 1] - P[:, 0], P[:, 2] - P[:, 0])
    n = np.zeros_like(V)
    for k in range(3):
        np.add.at(n, T[:, k], N)
    n /= np.maximum(np.linalg.norm(n, axis=1), 1e-15)[:, None]
    spot = np.unique(np.round(V, 5), axis=0, return_inverse=True)[1].ravel()
    s = np.sort(spot[T], 1)
    uniq, inv, many = np.unique(s, axis=0, return_inverse=True, return_counts=True)
    inv = inv.ravel()
    face = N / np.maximum(np.linalg.norm(N, axis=1), 1e-15)[:, None]
    total = np.zeros((len(uniq), 3))
    np.add.at(total, inv, face)
    inside = (many[inv] == 2) & (np.linalg.norm(total[inv], axis=1) < .01)
    T, U, M = T[~inside], U[~inside], M[~inside]
    first = to = np.arange(len(V))
    if merge:
        _, first, to = np.unique(np.column_stack([spot, np.round(n * 50).astype(int)]), axis=0, return_index=True, return_inverse=True)
    T = to.ravel()[T]
    # a triangle that has shrunk to a line sends Blender into an endless loop when it opens the mesh, and so does the same one twice
    good = (T[:, 0] != T[:, 1]) & (T[:, 1] != T[:, 2]) & (T[:, 2] != T[:, 0])
    once = np.zeros(len(T), bool)
    once[np.unique(np.sort(T, 1), axis=0, return_index=True)[1]] = True
    keep = good & once
    return V[first], T[keep], U[keep], M[keep], int(inside.sum())
