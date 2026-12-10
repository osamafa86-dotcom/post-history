import { ApiError } from '../../src/common/errors';
import { assertIfMatch, ifMatchSatisfied, normalizeIfMatch } from '../../src/common/preconditions';

// الوسم الضعيف الذي تصنعه شبكة التوزيع حين تضغط الرد (ADR 0012، ملحق الوسم الضعيف)
function status(fn: () => void): number | undefined {
  try {
    fn();
    return undefined;
  } catch (e) {
    return (e as ApiError).status;
  }
}

describe('If-Match normalization', () => {
  it('treats W/"3" as its strong value', () => {
    expect(normalizeIfMatch('W/"3"')).toBe('"3"');
    expect(normalizeIfMatch('  W/"3"  ')).toBe('"3"');
    expect(status(() => assertIfMatch('W/"3"', 3))).toBeUndefined();
  });

  it('rejects W/"3" against 4 with 412', () => {
    expect(status(() => assertIfMatch('W/"3"', 4))).toBe(412);
  });

  it('keeps the strong form as before', () => {
    expect(normalizeIfMatch('"3"')).toBe('"3"');
    expect(status(() => assertIfMatch('"3"', 3))).toBeUndefined();
    expect(status(() => assertIfMatch(' "3" ', 3))).toBeUndefined();
    expect(status(() => assertIfMatch('"3"', 4))).toBe(412);
    expect(status(() => assertIfMatch(undefined, 4))).toBeUndefined();
  });

  it('strips one encoder suffix that the edge appends to the strong tag, weakened or not', () => {
    for (const [sent, strong] of [['"3-gzip"', '"3"'], ['W/"3-zstd"', '"3"'], ['"3-br"', '"3"'], [' W/"3-gzip" ', '"3"']]) {
      expect(normalizeIfMatch(sent)).toBe(strong);
    }
    expect(status(() => assertIfMatch('"3-gzip"', 3))).toBeUndefined();
    expect(status(() => assertIfMatch('W/"3-zstd"', 3))).toBeUndefined();
    expect(status(() => assertIfMatch('"3-gzip"', 4))).toBe(412);
    expect(ifMatchSatisfied('W/"1734000000000000-gzip"', '"1734000000000000"')).toBe(true);
  });

  it('rejects malformed values, including a lowercase or unquoted weak prefix', () => {
    for (const bad of ['W/3', 'w/"3"', '3', '"3', 'W/W/"3"', '*', '"a"', '', '"3-"', '"3-gzip-x"', '"3-gz.ip"', '"-gzip"', '"3"-gzip', 'W/"3-"']) {
      expect(normalizeIfMatch(bad)).toBeNull();
      expect(status(() => assertIfMatch(bad, 3))).toBe(412);
    }
  });

  it('compares opaque string tags (buyers, listings) by value', () => {
    expect(ifMatchSatisfied('W/"1734000000000000"', '"1734000000000000"')).toBe(true);
    expect(ifMatchSatisfied('"1734000000000000"', '"1734000000000000"')).toBe(true);
    expect(ifMatchSatisfied('W/"1"', '"2"')).toBe(false);
    expect(ifMatchSatisfied('w/"1"', '"1"')).toBe(false);
    expect(ifMatchSatisfied(undefined, '"1"')).toBe(true);
  });
});
