import { randomInt } from "node:crypto";

import { bad, id } from "./util.ts";

import type { SceneElement } from "./scenes.ts";

/**
 * The short form agents and scripts describe drawings in. The editor's own
 * converter needs a browser to measure text, so sizes are estimated here and
 * corrected by the editor when it opens the scene.
 */
export type Skeleton = {
  id?: string;
  type:
    | "rectangle"
    | "ellipse"
    | "diamond"
    | "text"
    | "arrow"
    | "line"
    | "frame";
  x?: number;
  y?: number;
  width?: number;
  height?: number;
  text?: string;
  fontSize?: number;
  strokeColor?: string;
  backgroundColor?: string;
  start?: string;
  end?: string;
  points?: [number, number][];
  frameId?: string;
};

const TYPES = [
  "rectangle",
  "ellipse",
  "diamond",
  "text",
  "arrow",
  "line",
  "frame",
];
const EXCALIFONT = 5;
const LINE_HEIGHT = 1.25;
const GAP = 6;

const number = (value: unknown, fallback: number) =>
  Number.isFinite(value) ? (value as number) : fallback;

const measure = (text: string, fontSize: number) => {
  const lines = text.split("\n");
  const longest = Math.max(...lines.map((line) => line.length), 1);
  return {
    width: Math.ceil(longest * fontSize * 0.55),
    height: Math.ceil(lines.length * fontSize * LINE_HEIGHT),
  };
};

const wrap = (text: string, fontSize: number, maxWidth: number) => {
  const perLine = Math.max(4, Math.floor(maxWidth / (fontSize * 0.55)));
  return text
    .split("\n")
    .flatMap((line) => {
      const lines: string[] = [];
      let current = "";
      for (const word of line.split(" ")) {
        if (current && `${current} ${word}`.length > perLine) {
          lines.push(current);
          current = word;
        } else {
          current = current ? `${current} ${word}` : word;
        }
      }
      return [...lines, current];
    })
    .join("\n");
};

const base = (input: Skeleton, elementId: string): SceneElement => ({
  id: elementId,
  type: input.type,
  x: number(input.x, 0),
  y: number(input.y, 0),
  width: number(input.width, 200),
  height: number(input.height, 100),
  angle: 0,
  strokeColor: input.strokeColor ?? "#1e1e1e",
  backgroundColor: input.backgroundColor ?? "transparent",
  fillStyle: "solid",
  strokeWidth: 2,
  strokeStyle: "solid",
  roughness: 1,
  opacity: 100,
  groupIds: [],
  frameId: input.frameId ?? null,
  roundness: null,
  seed: randomInt(2 ** 31),
  version: 1,
  versionNonce: randomInt(2 ** 31),
  isDeleted: false,
  boundElements: [],
  updated: Date.now(),
  link: null,
  locked: false,
});

const textElement = (
  input: Skeleton,
  elementId: string,
  text: string,
  container?: SceneElement,
): SceneElement => {
  const fontSize = number(input.fontSize, 20);
  const shown = container ? wrap(text, fontSize, container.width - 20) : text;
  const size = measure(shown, fontSize);
  return {
    ...base({ ...input, type: "text" }, elementId),
    ...size,
    ...(container && {
      x: container.x + (container.width - size.width) / 2,
      y: container.y + (container.height - size.height) / 2,
    }),
    backgroundColor: "transparent",
    text: shown,
    originalText: text,
    fontSize,
    fontFamily: EXCALIFONT,
    textAlign: container ? "center" : "left",
    verticalAlign: container ? "middle" : "top",
    containerId: container?.id ?? null,
    autoResize: true,
    lineHeight: LINE_HEIGHT,
    // tells the editor to measure it
    customData: { estimated: true },
  };
};

type Point = { x: number; y: number };
const centerOf = (element: SceneElement): Point => ({
  x: element.x + element.width / 2,
  y: element.y + element.height / 2,
});

/** where the line from the shape's center towards `target` leaves the shape */
const edgeTowards = (element: SceneElement, target: Point): Point => {
  const center = centerOf(element);
  const dx = target.x - center.x;
  const dy = target.y - center.y;
  if (!dx && !dy) {
    return center;
  }
  const halfW = element.width / 2 + GAP;
  const halfH = element.height / 2 + GAP;
  const nx = Math.abs(dx) / halfW;
  const ny = Math.abs(dy) / halfH;
  const scale =
    element.type === "ellipse"
      ? 1 / Math.hypot(nx, ny)
      : element.type === "diamond"
      ? 1 / (nx + ny)
      : 1 / Math.max(nx, ny);
  return { x: center.x + dx * scale, y: center.y + dy * scale };
};

const isBindable = (element: SceneElement | undefined) =>
  !!element &&
  ["rectangle", "ellipse", "diamond", "text", "image"].includes(element.type);

/**
 * Returns new elements, plus changed copies of `existing` ones that arrows
 * were attached to.
 */
export const fromSkeletons = (
  input: Skeleton[],
  existing: SceneElement[],
): SceneElement[] => {
  if (!Array.isArray(input) || !input.length) {
    throw bad("elements must be a non-empty list");
  }
  const known = new Map(existing.map((element) => [element.id, element]));
  /** callers' own ids -> the ones used in the scene */
  const ids = new Map<string, string>();
  const created: SceneElement[] = [];
  const changed = new Map<string, SceneElement>();

  for (const item of input) {
    if (!TYPES.includes(item?.type)) {
      throw bad(`Unknown element type. Use one of: ${TYPES.join(", ")}`);
    }
    if (item.id) {
      ids.set(
        item.id,
        known.has(item.id) ? id() : String(item.id).slice(0, 100),
      );
    }
  }
  const idOf = (item: Skeleton) => (item.id ? ids.get(item.id)! : id());
  const find = (ref: string) => {
    const elementId = ids.get(ref) ?? ref;
    const element =
      created.find((candidate) => candidate.id === elementId) ??
      changed.get(elementId) ??
      known.get(elementId);
    if (!isBindable(element)) {
      throw bad(`Arrow refers to "${ref}", which isn't a shape in this scene`);
    }
    return element!;
  };
  const attach = (
    element: SceneElement,
    bound: { id: string; type: string },
  ) => {
    const boundElements = [...(element.boundElements ?? []), bound];
    if (created.includes(element)) {
      element.boundElements = boundElements;
    } else {
      changed.set(element.id, {
        ...element,
        boundElements,
        version: element.version + 1,
        versionNonce: randomInt(2 ** 31),
        updated: Date.now(),
      });
    }
  };

  const isLinear = (item: Skeleton) =>
    item.type === "arrow" || item.type === "line";

  for (const item of input.filter((entry) => !isLinear(entry))) {
    const frameId = item.frameId
      ? ids.get(item.frameId) ?? item.frameId
      : undefined;
    const placed = { ...item, frameId };
    const elementId = idOf(item);
    if (item.type === "text") {
      created.push(textElement(placed, elementId, String(item.text ?? "")));
      continue;
    }
    const shape = base(placed, elementId);
    if (item.type === "frame") {
      created.push({
        ...shape,
        width: number(item.width, 960),
        height: number(item.height, 540),
        strokeColor: "#bbb",
        name: item.text ?? null,
      });
      continue;
    }
    if (item.type === "rectangle") {
      shape.roundness = { type: 3 };
    }
    created.push(shape);
    if (item.text) {
      const label = textElement(
        { ...placed, strokeColor: item.strokeColor },
        id(),
        String(item.text),
        shape,
      );
      shape.boundElements = [{ id: label.id, type: "text" }];
      shape.height = Math.max(shape.height, label.height + 20);
      label.y = shape.y + (shape.height - label.height) / 2;
      created.push(label);
    }
  }

  for (const item of input.filter(isLinear)) {
    const line = base(item, idOf(item));
    line.roundness = { type: 2 };
    const start = item.start ? find(item.start) : null;
    const end = item.end ? find(item.end) : null;
    let points = (item.points ?? [])
      .filter((point) => Array.isArray(point))
      .map(([x, y]) => ({
        x: line.x + number(x, 0),
        y: line.y + number(y, 0),
      }));
    if (points.length < 2) {
      points = [
        { x: line.x, y: line.y },
        { x: line.x + line.width, y: line.y + number(item.height, 0) },
      ];
    }
    if (start) {
      points[0] = edgeTowards(start, end ? centerOf(end) : points[1]);
    }
    if (end) {
      points[points.length - 1] = edgeTowards(
        end,
        start ? centerOf(start) : points[points.length - 2],
      );
    }
    const [origin] = points;
    const xs = points.map((point) => point.x);
    const ys = points.map((point) => point.y);
    const binding = (element: SceneElement | null) =>
      item.type === "arrow" && element
        ? { elementId: element.id, fixedPoint: [0.5001, 0.5001], mode: "orbit" }
        : null;
    Object.assign(line, {
      x: origin.x,
      y: origin.y,
      width: Math.max(...xs) - Math.min(...xs),
      height: Math.max(...ys) - Math.min(...ys),
      points: points.map((point) => [point.x - origin.x, point.y - origin.y]),
      startBinding: binding(start),
      endBinding: binding(end),
      startArrowhead: null,
      endArrowhead: item.type === "arrow" ? "arrow" : null,
      ...(item.type === "arrow" ? { elbowed: false } : { polygon: false }),
    });
    created.push(line);
    if (item.type === "arrow") {
      for (const element of new Set([start, end])) {
        if (element) {
          attach(element, { id: line.id, type: "arrow" });
        }
      }
      if (item.text) {
        const label = textElement(
          { ...item, fontSize: item.fontSize ?? 16 },
          id(),
          item.text,
        );
        const middle = points.length >> 1;
        label.x = (points[middle - 1].x + points[middle].x - label.width) / 2;
        label.y = (points[middle - 1].y + points[middle].y - label.height) / 2;
        Object.assign(label, {
          containerId: line.id,
          textAlign: "center",
          verticalAlign: "middle",
        });
        line.boundElements = [{ id: label.id, type: "text" }];
        created.push(label);
      }
    }
  }
  return [...changed.values(), ...created];
};
