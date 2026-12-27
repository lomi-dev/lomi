import { indentationMarkers } from "@replit/codemirror-indentation-markers";
import { showMinimap } from "@replit/codemirror-minimap";
import { highlightingFor, syntaxTree } from "@codemirror/language";
import {
  type EditorState,
  type Extension,
  RangeSetBuilder,
} from "@codemirror/state";
import {
  Decoration,
  type DecorationSet,
  EditorView,
  ViewPlugin,
  type ViewUpdate,
  highlightTrailingWhitespace,
  highlightWhitespace,
} from "@codemirror/view";
import { highlightTree } from "@lezer/highlight";
import type { EditorViewSettings } from "./editor-view-settings.ts";

const bracketColorCount = 3;
const bracketChars = "()[]{}";
const stickyMaxLines = 5;
const stickyMaxChars = 200;

export interface BracketDepth {
  from: number;
  to: number;
  depth: number;
}

/**
 * Nesting depth of every bracket token in [from, to). Depth comes from the
 * syntax tree (enclosing bracket pairs), so it is right for a partial range and
 * brackets inside strings and comments are never tokens.
 */
export function bracketDepths(
  state: EditorState,
  from: number,
  to: number,
): BracketDepth[] {
  const result: BracketDepth[] = [];
  syntaxTree(state).iterate({
    from,
    to,
    enter(node) {
      if (!bracketChars.includes(node.name) || node.name.length !== 1) return;
      let depth = 0;
      // The token's parent is its own pair; count the pairs around it.
      for (let up = node.node.parent?.parent; up; up = up.parent) {
        const first = up.firstChild;
        if (first && "([{".includes(first.name) && first.name) depth++;
      }
      result.push({ from: node.from, to: node.to, depth });
      return false;
    },
  });
  return result;
}

/**
 * Start line numbers (outermost first) of the multi-line blocks enclosing the
 * given top visible line that start above it.
 */
export function stickyLines(
  state: EditorState,
  topLine: number,
  max = stickyMaxLines,
): number[] {
  const line = state.doc.line(topLine);
  const indent = /^\s*/.exec(state.sliceDoc(line.from, line.to))![0].length;
  const found: number[] = [];
  const pos = line.from + indent;
  for (
    let node = syntaxTree(state).resolveInner(pos, 1);
    node.parent; // The root spans the whole document and is never sticky.
    node = node.parent
  ) {
    const start = state.doc.lineAt(node.from).number;
    if (
      start < topLine &&
      state.doc.lineAt(node.to).number > start &&
      !found.includes(start)
    )
      found.push(start);
  }
  return found.reverse().slice(0, max);
}

const bracketMarks = Array.from({ length: bracketColorCount }, (_, i) =>
  Decoration.mark({ class: `cm-bracket-depth-${i}` }),
);

const bracketColors = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet;
    constructor(view: EditorView) {
      this.decorations = build(view);
    }
    update(update: ViewUpdate) {
      if (update.docChanged || update.viewportChanged)
        this.decorations = build(update.view);
    }
  },
  { decorations: (plugin) => plugin.decorations },
);

function build(view: EditorView): DecorationSet {
  const builder = new RangeSetBuilder<Decoration>();
  let last = -1;
  for (const { from, to } of view.visibleRanges)
    for (const bracket of bracketDepths(view.state, from, to))
      if (bracket.from > last) {
        builder.add(
          bracket.from,
          bracket.to,
          bracketMarks[bracket.depth % bracketColorCount]!,
        );
        last = bracket.from;
      }
  return builder.finish();
}

const bracketTheme = EditorView.baseTheme({
  ".cm-bracket-depth-0": { color: "var(--color-warning, #ffb224)" },
  ".cm-bracket-depth-1": { color: "var(--lomi-success, #3dd68c)" },
  ".cm-bracket-depth-2": { color: "var(--color-info, #ae8dff)" },
});

const stickyTheme = EditorView.baseTheme({
  ".cm-sticky-scroll": {
    position: "absolute",
    left: 0,
    zIndex: 5,
    overflow: "hidden",
    backgroundColor: "var(--editor-background)",
    borderBottom: "1px solid var(--color-outline, transparent)",
    boxShadow:
      "0 2px 4px color-mix(in srgb, var(--color-outline) 60%, transparent)",
  },
  ".cm-sticky-scroll-line": {
    overflow: "hidden",
    whiteSpace: "pre",
    cursor: "pointer",
    paddingRight: "var(--space-12, 12px)",
  },
  ".cm-sticky-scroll-line:hover": {
    backgroundColor: "var(--editor-active-line)",
  },
});

function renderLine(state: EditorState, number: number, row: HTMLElement) {
  const line = state.doc.line(number);
  const end = Math.min(line.to, line.from + stickyMaxChars);
  const text = state.sliceDoc(line.from, end);
  const tree = syntaxTree(state);
  let at = line.from;
  const put = (to: number, cls: string) => {
    if (to <= at) return;
    const part = text.slice(at - line.from, to - line.from);
    if (cls) {
      const span = document.createElement("span");
      span.className = cls;
      span.textContent = part;
      row.append(span);
    } else row.append(part);
    at = to;
  };
  highlightTree(
    tree,
    { style: (tags) => highlightingFor(state, tags) },
    (from, to, cls) => {
      put(from, "");
      put(to, cls);
    },
    line.from,
    end,
  );
  put(end, "");
}

class StickyScroll {
  dom = document.createElement("div");
  key = "";
  dirty = true;
  onScroll = () => this.schedule();
  view: EditorView;
  constructor(view: EditorView) {
    this.view = view;
    this.dom.className = "cm-sticky-scroll";
    this.dom.style.display = "none";
    this.dom.addEventListener("mousedown", (event) => {
      const row = (event.target as HTMLElement).closest<HTMLElement>(
        "[data-line]",
      );
      if (!row) return;
      event.preventDefault();
      const line = this.view.state.doc.line(Number(row.dataset.line));
      this.view.dispatch({
        selection: { anchor: line.from },
        effects: EditorView.scrollIntoView(line.from, {
          y: "start",
          yMargin:
            Array.prototype.indexOf.call(this.dom.children, row) *
            this.view.defaultLineHeight,
        }),
      });
      this.view.focus();
    });
    view.dom.append(this.dom);
    view.scrollDOM.addEventListener("scroll", this.onScroll, { passive: true });
    this.schedule();
  }
  update(update: ViewUpdate) {
    if (update.docChanged) this.dirty = true;
    if (update.docChanged || update.viewportChanged || update.geometryChanged)
      this.schedule();
  }
  destroy() {
    this.view.scrollDOM.removeEventListener("scroll", this.onScroll);
    this.dom.remove();
  }
  schedule() {
    this.view.requestMeasure<{
      lines: number[];
      top: number;
      left: number;
      right: number;
    }>({
      key: this,
      read: (view) => {
        const lh = view.defaultLineHeight;
        const scroller = view.scrollDOM.getBoundingClientRect();
        const base = scroller.top - view.documentTop;
        let lines: number[] = [];
        // Covered lines shift the "top line"; settle in a few passes.
        for (let pass = 0; pass < 3; pass++) {
          const block = view.lineBlockAtHeight(base + lines.length * lh);
          const next = stickyLines(
            view.state,
            view.state.doc.lineAt(block.from).number,
          );
          if (next.length === lines.length) break;
          lines = next;
        }
        const content = view.contentDOM.getBoundingClientRect();
        const minimap =
          view.dom.querySelector<HTMLElement>(".cm-minimap-gutter");
        return {
          lines,
          top: view.scrollDOM.offsetTop,
          left: content.left - view.dom.getBoundingClientRect().left,
          right:
            view.scrollDOM.offsetWidth -
            view.scrollDOM.clientWidth +
            (minimap?.offsetWidth ?? 0),
        };
      },
      write: ({ lines, top, left, right }, view) => {
        const key = lines.join(",");
        const { style } = this.dom;
        style.top = `${top}px`;
        style.right = `${right}px`;
        style.paddingLeft = `${left}px`;
        style.display = lines.length ? "" : "none";
        if (key === this.key && !this.dirty) return;
        this.key = key;
        this.dirty = false;
        this.dom.replaceChildren(
          ...lines.map((number) => {
            const row = document.createElement("div");
            row.className = "cm-sticky-scroll-line";
            row.dataset.line = String(number);
            row.style.height = `${view.defaultLineHeight}px`;
            row.style.lineHeight = `${view.defaultLineHeight}px`;
            row.style.tabSize = String(view.state.tabSize);
            renderLine(view.state, number, row);
            return row;
          }),
        );
      },
    });
  }
}

/** Display-only editor features for the given settings; pure in its inputs. */
export function editorVisuals(
  settings: EditorViewSettings,
  large: boolean,
): Extension {
  const whitespace =
    settings.whitespace === "all"
      ? highlightWhitespace()
      : settings.whitespace === "trailing"
        ? highlightTrailingWhitespace()
        : [];
  // Huge files have no parser and need to stay fast: whitespace only.
  if (large) return whitespace;
  return [
    whitespace,
    settings.indentGuides
      ? indentationMarkers({
          colors: {
            light: "var(--color-surface-container-highest, #dcdce2)",
            dark: "var(--color-surface-container-highest, #262626)",
            activeLight: "var(--color-secondary, #6e6e7a)",
            activeDark: "var(--color-secondary, #999999)",
          },
        })
      : [],
    settings.bracketPairColors ? [bracketColors, bracketTheme] : [],
    settings.minimap
      ? [
          showMinimap.compute([], () => ({
            create: () => ({ dom: document.createElement("div") }),
            displayText: "blocks",
            showOverlay: "mouse-over",
          })),
          EditorView.baseTheme({
            ".cm-minimap-box-shadow": {
              boxShadow: "12px 0 20px 5px var(--color-outline, #1a1a1a)",
            },
          }),
        ]
      : [],
    settings.stickyScroll
      ? [ViewPlugin.fromClass(StickyScroll), stickyTheme]
      : [],
  ];
}

// Local variables are not navigation symbols, as in VS Code breadcrumbs.
const symbolNodes =
  /^(?!Variable).*(Declaration|Definition|Item|Method|Function|Class)/;
const symbolNames =
  /^(VariableDefinition|PropertyDefinition|VariableName|BoundIdentifier|TypeIdentifier|Identifier|Name|DefName)$/;

/** Names of the declarations enclosing `pos`, outermost first. */
export function symbolPath(state: EditorState, pos: number): string[] {
  const names: string[] = [];
  for (
    let node = syntaxTree(state).resolveInner(pos, -1);
    node.parent;
    node = node.parent
  ) {
    if (!symbolNodes.test(node.name)) continue;
    for (let child = node.firstChild; child; child = child.nextSibling)
      if (symbolNames.test(child.name)) {
        names.push(
          state.sliceDoc(child.from, Math.min(child.to, child.from + 80)),
        );
        break;
      }
  }
  return names.reverse();
}
