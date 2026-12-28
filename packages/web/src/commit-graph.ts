import type { ReviewCommit } from "./types.js";

export type CommitGraphRow = {
  commit: ReviewCommit;
  lane: number;
  connections: number[];
  outside: number;
};

export type LaneSegment = { from: number; to: number; joins: boolean };
export type CommitGraph = {
  rows: CommitGraphRow[];
  lanes: LaneSegment[][];
  byId: Map<string, number>;
};

class MinHeap {
  private values: number[] = [];

  constructor(private readonly before = (a: number, b: number) => a < b) {}

  push(value: number) {
    let index = this.values.length;
    this.values.push(value);
    while (index > 0) {
      const parent = (index - 1) >>> 1;
      if (!this.before(value, this.values[parent])) break;
      this.values[index] = this.values[parent];
      index = parent;
    }
    this.values[index] = value;
  }

  pop(): number | undefined {
    const root = this.values[0];
    const last = this.values.pop();
    if (!this.values.length || last === undefined) return root;
    let index = 0;
    while (2 * index + 1 < this.values.length) {
      let child = 2 * index + 1;
      if (child + 1 < this.values.length && this.before(this.values[child + 1], this.values[child])) child++;
      if (!this.before(this.values[child], last)) break;
      this.values[index] = this.values[child];
      index = child;
    }
    this.values[index] = last;
    return root;
  }
}

function* layout(commits: ReviewCommit[]): Generator<void, CommitGraph> {
  const unique: ReviewCommit[] = [];
  const indexes = new Map<string, number>();
  for (let index = 0; index < commits.length; index++) {
    if (index % 512 === 0) yield;
    const commit = commits[index];
    if (commit.id && indexes.has(commit.id)) continue;
    if (commit.id) indexes.set(commit.id, unique.length);
    unique.push(commit);
  }

  const childCounts = new Uint32Array(unique.length);
  const parentIndexes: number[][] = [];
  const outside = new Uint32Array(unique.length);
  for (let index = 0; index < unique.length; index++) {
    if (index % 512 === 0) yield;
    const parents: number[] = [];
    const ids = unique[index].parents ?? [];
    for (const id of ids.length > 1 ? new Set(ids) : ids) {
      const parent = indexes.get(id);
      if (parent === undefined) outside[index]++;
      else if (parent !== index) {
        parents.push(parent);
        childCounts[parent]++;
      }
    }
    parentIndexes.push(parents);
  }

  const ready = new MinHeap((a, b) => {
    const difference = (unique[b].timestamp ?? 0) - (unique[a].timestamp ?? 0);
    return difference === 0 ? a < b : difference < 0;
  });
  for (let index = 0; index < unique.length; index++) {
    if (index % 512 === 0) yield;
    if (!childCounts[index]) ready.push(index);
  }

  const ordered: number[] = [];
  const positions = new Int32Array(unique.length).fill(-1);
  let fallback = 0;
  while (ordered.length < unique.length) {
    if (ordered.length % 512 === 0) yield;
    while (positions[fallback] >= 0) fallback++;
    // A cyclic payload isn't a DAG; still show those commits and skip backwards edges.
    const index = ready.pop() ?? fallback;
    positions[index] = ordered.length;
    ordered.push(index);
    for (const parent of parentIndexes[index]) {
      if (positions[parent] === -1 && --childCounts[parent] === 0) ready.push(parent);
    }
  }

  const rows: CommitGraphRow[] = [];
  const lanes: LaneSegment[][] = [];
  const byId = new Map<string, number>();
  const available = new MinHeap();
  const pendingLanes = new Map<number, number>();
  const takeLane = () => available.pop() ?? lanes.push([]) - 1;

  for (let row = 0; row < ordered.length; row++) {
    if (row % 512 === 0) yield;
    const index = ordered[row];
    const commit = unique[index];
    const lane = pendingLanes.get(index) ?? takeLane();
    pendingLanes.delete(index);
    const connections: number[] = [];
    let primary = true;
    let reusedLane = false;

    for (const parent of parentIndexes[index]) {
      const parentRow = positions[parent];
      if (parentRow <= row) continue;
      let targetLane = pendingLanes.get(parent);
      if (targetLane === undefined) {
        targetLane = primary ? lane : takeLane();
        reusedLane ||= targetLane === lane;
        pendingLanes.set(parent, targetLane);
        lanes[targetLane].push({ from: row, to: parentRow, joins: targetLane !== lane });
      }
      if (targetLane !== lane) connections.push(targetLane);
      primary = false;
    }

    if (!reusedLane) available.push(lane);
    if (commit.id) byId.set(commit.id, row);
    rows.push({ commit, lane, connections, outside: outside[index] });
  }
  return { rows, lanes, byId };
}

export function buildCommitGraph(commits: ReviewCommit[]) {
  const builder = layout(commits);
  for (;;) {
    const step = builder.next();
    if (step.done) return step.value;
  }
}

export async function buildLargeCommitGraph(commits: ReviewCommit[], signal: AbortSignal) {
  const builder = layout(commits);
  let deadline = performance.now() + 6;
  while (!signal.aborted) {
    const step = builder.next();
    if (step.done) return step.value;
    if (performance.now() >= deadline) {
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
      deadline = performance.now() + 6;
    }
  }
  return null;
}

export function firstSegmentAt(segments: LaneSegment[], start: number) {
  let low = 0;
  let high = segments.length;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if (segments[middle].to < start) low = middle + 1;
    else high = middle;
  }
  return low;
}
