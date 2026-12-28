import { CUSTOM_PROPERTY, customPropertyProblem, StyleProperty, styleKeywords, WEIGHT_KEYWORDS, toSrgbHex } from "../operators/computed-style";
import { MaskFadeEdges, ScrollPositionX } from "../operators/mask-fade";
import type { Profile } from "../schema/profile-schema";

type CustomProperties = Record<string, string | readonly string[]>;
export type Style = Record<string, string | number | readonly (string | number)[] | CustomProperties | { min: number } | { max: number }> & { custom_property?: CustomProperties };
export type Line = { defectError?: string; authored?: string; column?: number; designProperty?: string; indent?: number; path?: string; number: number; text: string };

export function fail(line: Line, problem: string): never {
  throw new Error((line.path ? line.path + ": " : "") + "line " + line.number + " (" + (line.authored ?? line.text) + "): " + problem);
}

export function roleOf(profile: Profile, name: string, line: Line) {
  if (!Object.hasOwn(profile.roles, name)) fail(line, "unknown profile role $" + name);
  return profile.roles[name]!;
}

// A CSS spelling is admitted only when the collector knows what it means.
// Geometry is always a rendered measurement, even if the name is also a CSS property.
const properties = new Map<string, StyleProperty>();
for (const property of Object.values(StyleProperty)) {
  if (property === StyleProperty.RotationDeg) continue;
  const name = property.replace(/_(px|srgb|em)$/, "").replaceAll("_", "-");
  properties.set(name, property);
}
properties.set("rotate", StyleProperty.RotationDeg);
properties.set("border-radius-max", StyleProperty.BorderRadiusPx);
properties.set("border-width-min", StyleProperty.BorderWidthPx);
properties.set("box-shadow", StyleProperty.BoxShadowKind);
properties.set("shadow", StyleProperty.BoxShadowKind);

properties.set("font-family", StyleProperty.FontFamilyFirst);
export const styleNames = [...properties.keys(), "background", "border"];

function hasBorderWidth(style: Style): boolean {
  return Object.hasOwn(style, StyleProperty.BorderWidthPx) || Object.hasOwn(style, StyleProperty.BorderWidthMaxPx);
}

export function compose(target: Style, additions: Style, line: Line): void {
  // One declaration can constrain both extrema. A second source cannot supply either.
  if (hasBorderWidth(target) && hasBorderWidth(additions)) fail(line, "duplicate border-width (styles cannot override one another)");
  for (const [key, value] of Object.entries(additions)) {
    if (key === CUSTOM_PROPERTY) {
      const properties = additions.custom_property;
      if (!properties || typeof properties !== "object") fail(line, "expected custom property declarations");
      for (const name of Object.keys(properties)) {
        if (Object.hasOwn(target.custom_property ?? {}, name)) fail(line, "duplicate " + name + " (styles cannot override one another)");
      }
      // Composition never changes the source style another assertion may use.
      target.custom_property = { ...target.custom_property, ...properties };
      continue;
    }
    if (!Object.values(StyleProperty).includes(key as StyleProperty)) fail(line, "unsupported style property " + key);
    if (Object.hasOwn(target, key)) fail(line, "duplicate " + key + " (styles cannot override one another)");
    target[key] = value;
  }
}

type NamedStyle = { value: Style; roles: readonly string[] };

// Resolve references while parsing the actual operand. Looking for "$" in
// source text misses composed styles and confuses literals with references.
export function styleScope(styles: ReadonlyMap<string, NamedStyle>, profile: Profile) {
  const roles = new Set<string>();
  function use(name: string, line: Line): Style {
    if (!name.startsWith("$")) {
      const found = styles.get(name) ?? fail(line, "unknown style " + name);
      found.roles.forEach((role) => roles.add(role));
      return found.value;
    }
    roles.add(name.slice(1));
    return roleStyle(name, profile, line);
  }
  return {
    use,
    roles,
    property: (name: string, raw: string, line: Line) => declaration(name, raw, profile, line, roles),
  };
}
export type StyleScope = ReturnType<typeof styleScope>;

function roleStyle(name: string, profile: Profile, line: Line): Style {
  const { value } = roleOf(profile, name.slice(1), line);
  if (typeof value !== "object" || !Object.keys(value).length) fail(line, "expected a style role");
  const result: Style = {};
  compose(result, value, line);
  return result;
}

export function parseLiteral(raw: string, line: Line): unknown {
  try {
    return JSON.parse(raw);
  } catch {
    return fail(line, "expected a literal value");
  }
}

// Keep commas in rgb() and in quoted values. Alternatives use the same
// property parser as a single value, so units, roles and colors agree.
function alternatives(raw: string, line: Line) {
  if (!raw.endsWith(")")) fail(line, "close one-of with )");
  const items: string[] = [];
  let depth = 0;
  let start = 7;
  let quoted = false;
  for (let i = start; i < raw.length; i++) {
    const ch = raw[i]!;
    if (quoted && ch === "\\") { i++; continue; }
    if (ch === '"') quoted = !quoted;
    if (quoted) continue;
    if ((ch === "," && !depth) || i === raw.length - 1) {
      const item = raw.slice(start, i).trim();
      if (!item || item.startsWith("one-of(")) fail(line, "supply a flat list of alternatives");
      items.push(item);
      start = i + 1;
    } else if (ch === "(") depth++;
    else if (ch === ")") depth--;
  }
  if (quoted || depth || !items.length) fail(line, "expected a complete one-of list");
  return items;
}

function declaration(name: string, raw: string, profile: Profile, line: Line, roles: Set<string>): Style {
  if (name.startsWith("--")) {
    if (name === "--") fail(line, "missing custom property name");
    const value = raw.startsWith("one-of(")
      ? alternatives(raw, line).map(item => item.startsWith('"') || /^-?\d/.test(item) ? parseLiteral(item, line) : item)
      : raw.startsWith('"') ? parseLiteral(raw, line) : raw;
    const problem = customPropertyProblem({ [name]: value });
    if (problem) fail(line, problem);
    return { [CUSTOM_PROPERTY]: { [name]: value as string | readonly string[] } };
  }
  if (name === "background") {
    return { ...declaration("background-color", raw, profile, line, roles), background_image: "none" };
  }
  if (name === "border") {
    if (raw !== "none") fail(line, "expected border: none, or specify border-width and border-color separately");
    return { border_width_max_px: 0 };
  }
  const key = properties.get(name) ?? fail(line, "unknown style property " + name);
  if (raw.startsWith("one-of(")) {
    const values = alternatives(raw, line).map(item => {
      const style = declaration(name, item, profile, line, roles);
      const value = style[key];
      if (Object.keys(style).length !== 1 || (typeof value !== "string" && typeof value !== "number"))
        fail(line, "choose single values for " + name + " instead of bounds or compound properties");
      return value;
    });
    return { [key]: values };
  }
  const bound = /^(>=|<=)\s*(.+)$/.exec(raw);
  if (bound) raw = bound[2]!;
  const numeric = key === StyleProperty.RotationDeg || key.endsWith("_px") || key.endsWith("_em") || key === StyleProperty.FontWeight || key === StyleProperty.Opacity;
  if (bound && !numeric) fail(line, "only numeric styles accept bounds");
  const isPaint = key === StyleProperty.FillSrgb || key === StyleProperty.StrokeSrgb;
  if (isPaint && raw === "none") return { [key]: raw };
  if ((key === StyleProperty.MaskFadePx || key === StyleProperty.MaxHeightPx) && raw === "none" && !bound) return { [key]: raw };
  const unit = key === StyleProperty.RotationDeg ? "deg" : key.endsWith("_px") ? "px" : key.endsWith("_em") ? "em" : "";
  let value: string | number = raw;
  if (raw.startsWith("$")) {
    roles.add(raw.slice(1));
    const role = roleOf(profile, raw.slice(1), line);
    if (typeof role.value === "object") {
      if (!Object.hasOwn(role.value, key)) fail(line, raw + " does not define " + name);
      value = role.value[key]!;
    } else {
      if (unit && role.unit !== (unit === "px" ? "css-px" : unit)) fail(line, raw + " needs " + unit);
      value = role.value;
    }
  }
  if (key === StyleProperty.FontWeight && typeof value === "string" && Object.hasOwn(WEIGHT_KEYWORDS, value.toLowerCase()))
    value = WEIGHT_KEYWORDS[value.toLowerCase()]!;
  if (numeric) {
    if (typeof value === "string") {
      const m = /^(-?(?:\d+|\d*\.\d+))(px|em|deg)?$/.exec(value);
      if (!m || ((m[2] ?? "") !== unit && (m[2] || Number(m[1]) !== 0))) fail(line, "expected a number" + (unit ? " in " + unit : ""));
      value = Number(m[1]);
    }
    if (!Number.isFinite(value) || (key === StyleProperty.Opacity && (value < 0 || value > 1))) fail(line, "invalid " + name);
    if (key === StyleProperty.BorderRadiusPx && value < 0) fail(line, "border-radius needs a nonnegative pixel length");
    if (bound) {
      // A lower bound checks the smallest side or corner, an upper bound the largest.
      const lower = bound[1] === ">=";
      const field = name === "border-width" && !lower ? StyleProperty.BorderWidthMaxPx
        : name === "border-radius" && lower ? StyleProperty.BorderRadiusMinPx : key;
      return { [field]: lower ? { min: value } : { max: value } };
    }
    if (name === "border-radius") {
      return { border_radius_min_px: value, border_radius_px: value };
    }
    // A one-sided border must fail both a no-border and a uniform positive-width claim.
    if (name === "border-width") return value === 0 ? { border_width_max_px: 0 } : { border_width_px: value, border_width_max_px: value };
  } else if (key === StyleProperty.FontFamilyFirst && typeof value === "string" && value.startsWith('"')) {
    const family = parseLiteral(value, line);
    if (typeof family !== "string" || !family.trim() || family.includes(",")) fail(line, "expected one nonempty first font family without commas");
    value = family;
  } else if (key.endsWith("_srgb")) {
    value = toSrgbHex(String(value)) ?? fail(line, "expected an sRGB color");
  } else if (typeof value !== "string" || !/^[\w-]+(?: [\w-]+)*$/.test(value)) {
    fail(line, "expected a normalized keyword or name");
  }
  const choices = key === StyleProperty.ScrollPositionX ? Object.values(ScrollPositionX)
    : key === StyleProperty.MaskFadeEdges ? Object.values(MaskFadeEdges)
    : styleKeywords.get(key);
  if (choices) {
    const keyword = String(value).toLowerCase();
    value = choices.find(choice => choice.toLowerCase() === keyword) ?? fail(line, "expected " + name + ": " + choices.join(" or "));
  }
  return { [key]: value };
}
