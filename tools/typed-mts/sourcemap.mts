// KOTOBA-1034 Slice S-A: SourceMap v3 (VLQ) generation and original-position
// lookup. Generated (line, col) maps back to source .kotoba (line, col),
// exact on both axes. A diagnostic with no segment on its generated line is
// unmapped and therefore a :generated-wrapper-error (never a user error).
//
// Prototype reuse: itonami-agent-sform-osdk/compiler/sourcemap.mts, with the
// lookup tightened so a missing segment on the target line returns null
// instead of falling back to an earlier line.

const BASE64_CHARS = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

export function encodeVlq(value: number): string {
  let vlq = value < 0 ? ((-value) << 1) + 1 : value << 1;
  let encoded = "";
  do {
    let digit = vlq & 31;
    vlq >>>= 5;
    if (vlq > 0) {
      digit |= 32;
    }
    encoded += BASE64_CHARS[digit]!;
  } while (vlq > 0);
  return encoded;
}

export function decodeVlqSegment(segment: string): number[] {
  const values: number[] = [];
  let i = 0;
  while (i < segment.length) {
    let result = 0;
    let shift = 0;
    let continuation = true;
    while (continuation) {
      if (i >= segment.length) {
        throw new Error(`Truncated VLQ segment: '${segment}'`);
      }
      const ch = segment[i++]!;
      const digit = BASE64_CHARS.indexOf(ch);
      if (digit === -1) {
        throw new Error(`Invalid Base64 VLQ char '${ch}'`);
      }
      continuation = (digit & 32) !== 0;
      result += (digit & 31) << shift;
      shift += 5;
    }
    const isNegative = (result & 1) === 1;
    const shifted = result >>> 1;
    values.push(isNegative ? -shifted : shifted);
  }
  return values;
}

export interface MappingSegment {
  genLine: number; // 1-based line in generated .mts
  genCol: number; // 0-based column in generated .mts
  origLine: number; // 1-based line in source .kotoba
  origCol: number; // 0-based column in source .kotoba
}

export interface SourceMapV3 {
  version: 3;
  file: string;
  sourceRoot: string;
  sources: string[];
  sourcesContent: string[];
  names: string[];
  mappings: string;
}

export function buildSourceMapV3(options: {
  file: string;
  source: string;
  sourceContent: string;
  segments: MappingSegment[];
}): SourceMapV3 {
  const byLine = new Map<number, MappingSegment[]>();
  let maxLine = 1;
  for (const seg of options.segments) {
    if (seg.genLine > maxLine) maxLine = seg.genLine;
    const list = byLine.get(seg.genLine) ?? [];
    list.push(seg);
    byLine.set(seg.genLine, list);
  }

  let prevSourceIdx = 0;
  let prevOrigLine = 0;
  let prevOrigCol = 0;
  const lineStrings: string[] = [];

  for (let lineNum = 1; lineNum <= maxLine; lineNum++) {
    const segs = (byLine.get(lineNum) ?? []).slice().sort((a, b) => a.genCol - b.genCol);
    let prevGenCol = 0;
    const encodedSegs: string[] = [];
    for (const seg of segs) {
      const origLine0 = Math.max(0, seg.origLine - 1);
      const origCol0 = Math.max(0, seg.origCol);
      encodedSegs.push(
        `${encodeVlq(seg.genCol - prevGenCol)}${encodeVlq(0 - prevSourceIdx)}${encodeVlq(origLine0 - prevOrigLine)}${encodeVlq(origCol0 - prevOrigCol)}`,
      );
      prevGenCol = seg.genCol;
      prevSourceIdx = 0;
      prevOrigLine = origLine0;
      prevOrigCol = origCol0;
    }
    lineStrings.push(encodedSegs.join(","));
  }

  return {
    version: 3,
    file: options.file,
    sourceRoot: "",
    sources: [options.source],
    sourcesContent: [options.sourceContent],
    names: [],
    mappings: lineStrings.join(";"),
  };
}

export interface OriginalPosition {
  source: string;
  line: number; // 1-based
  column: number; // 1-based
}

export function lookupOriginalPosition(
  map: SourceMapV3,
  genLine1Based: number,
  genCol1Based: number,
): OriginalPosition | null {
  const lines = map.mappings.split(";");
  let origLine0 = 0;
  let origCol0 = 0;
  let srcIdx = 0;
  const targetLineIdx = genLine1Based - 1;
  const targetCol0 = Math.max(0, genCol1Based - 1);

  for (let lIdx = 0; lIdx < lines.length && lIdx <= targetLineIdx; lIdx++) {
    const lineStr = lines[lIdx]!;
    let genCol0 = 0;
    if (lineStr.length === 0) {
      if (lIdx === targetLineIdx) return null;
      continue;
    }
    let bestOnTarget: { genCol0: number; origLine0: number; origCol0: number; srcIdx: number } | null = null;
    for (const seg of lineStr.split(",")) {
      if (!seg) continue;
      const nums = decodeVlqSegment(seg);
      if (nums.length < 4) continue;
      genCol0 += nums[0]!;
      srcIdx += nums[1]!;
      origLine0 += nums[2]!;
      origCol0 += nums[3]!;
      if (lIdx === targetLineIdx && genCol0 <= targetCol0) {
        bestOnTarget = { genCol0, origLine0, origCol0, srcIdx };
      }
    }
    if (lIdx === targetLineIdx) {
      if (!bestOnTarget) return null;
      return {
        source: map.sources[bestOnTarget.srcIdx] ?? map.sources[0] ?? "",
        line: bestOnTarget.origLine0 + 1,
        column: bestOnTarget.origCol0 + 1,
      };
    }
  }
  return null;
}
