import type {
  Cell,
  Color,
  Row,
  TerminalGridSnapshot,
} from "../../remote-web/src/terminal-grid-model.ts";

/**
 * Paints a Host terminal grid (Remote Web's `TerminalGridModel`) onto xterm as escape
 * sequences. The structured renderer validates the whole state on every update (about
 * 100 ms for a full 32k-cell grid), too slow for keystroke echo; xterm parses a repaint
 * of the changed rows in a few milliseconds.
 *
 * The painter only writes text it generated from the grid: cell text is stripped of
 * control characters, so Host data never reaches xterm's parser as a sequence. It
 * remembers what it painted per screen row (the cell objects, which the model replaces
 * on every change) and repaints rows whose cells changed. Normal-buffer scrolling is
 * followed through the identity of the screen's top row, so lines that leave the
 * screen enter xterm's scrollback in order.
 */
const ESC = "\x1b";
const CONTROL = /[\u0000-\u001f\u007f-\u009f]/gu;
const FLAG_SGR: Array<[number, string]> = [
  [1, "1"],
  [2, "2"],
  [4, "3"],
  [8, "7"],
  [16, "8"],
  [32, "9"],
  [64, "5"],
];
const MOUSE_TRACKING = ["", "9", "1000", "1002", "1003"];
const MOUSE_ENCODING = ["", "1005", "1006"];
const CURSOR_SHAPE = { block: 1, underline: 3, bar: 5 } as const;

const cup = (row: number, col: number) => `${ESC}[${row};${col}H`;
const clean = (text: string) => text.replace(CONTROL, "");
const hex = (n: number) => (n & 255).toString(16).padStart(2, "0");

function colorSgr(base: number, color: Color | null): string {
  if (!color || color.kind === "default") return "";
  if (color.kind === "indexed") return `;${base};5;${color.index & 255}`;
  return `;${base};2;${color.r & 255};${color.g & 255};${color.b & 255}`;
}

/** OSC 8 parameters of a link (`;` closes it); only web and mail links, as the structured renderer allows. */
function linkTarget(link: Cell["style"]["link"]): string {
  if (!link || !/^(https?:|mailto:)/i.test(link.uri)) return ";";
  const id = clean(link.id).replace(/[:;=]/g, "").slice(0, 250);
  return `${id ? `id=${id}` : ""};${clean(link.uri).slice(0, 4096)}`;
}

export class GridPainter {
  private readonly styles = new Map<Cell["style"], string>();
  /** The cells (by identity) last painted on each screen row of the active buffer. */
  private painted: Array<Cell[] | undefined> = [];
  private top?: Row;
  private alternate = false;
  private started = false;
  private modes = "";
  private title: string | null = null;
  private colors: Array<string | undefined> = [];

  /**
   * Escape text that brings an xterm showing the previous paint to `grid`. A new painter
   * expects a freshly reset xterm with the grid's geometry.
   */
  paint(grid: TerminalGridSnapshot): string {
    const { rows, cols, lines } = grid;
    const start = Math.max(0, lines.length - rows);
    const alternate = grid.active === "alternate";
    let out = `${ESC}[?2026h${ESC}[?25l`;
    if (!this.started) {
      this.started = true;
      if (!alternate) {
        // Lines are written from the top: history scrolls into xterm's scrollback in order.
        out += cup(1, 1);
        for (let y = 0; y < start + rows; y++) {
          if (y) out += "\r\n";
          out += this.row(lines[y], cols);
          if (y >= start) this.painted[y - start] = lines[y]?.cells.slice();
        }
        this.top = lines[start];
      }
    }
    if (alternate !== this.alternate) {
      // Mode 47 switches without clearing: xterm keeps the normal screen for the switch back.
      out += `${ESC}[?47${alternate ? "h" : "l"}`;
      this.alternate = alternate;
      this.painted = [];
    }
    if (!alternate) {
      const at = this.top ? lines.indexOf(this.top) : -1;
      if (at >= 0 && at < start) {
        out += cup(rows, 1);
        // Lines the old screen never showed are painted on the bottom row before they scroll away.
        for (let y = at + rows; y < start + rows; y++)
          out += "\r\n" + (y < start ? this.row(lines[y], cols) : "");
        this.painted = [];
      } else if (at !== start) this.painted = [];
      this.top = lines[start];
    }
    for (let y = 0; y < rows; y++) {
      const line = lines[start + y];
      const before = this.painted[y];
      const cells = line?.cells;
      if (
        before &&
        cells &&
        before.length === cells.length &&
        before.every((cell, x) => cell === cells[x])
      )
        continue;
      out += cup(y + 1, 1) + this.row(line, cols);
      this.painted[y] = cells ? cells.slice() : undefined;
    }
    out += this.state(grid);
    return out + `${ESC}[?2026l`;
  }

  private sgr(cell: Cell): string {
    let sgr = this.styles.get(cell.style);
    if (sgr === undefined) {
      const s = cell.style;
      sgr = `${ESC}[0`;
      for (const [bit, code] of FLAG_SGR) if (s.flags & bit) sgr += ";" + code;
      const underline = Math.min(5, Math.max(0, s.underlineStyle | 0));
      if (underline) sgr += underline === 1 ? ";4" : `;4:${underline}`;
      sgr +=
        colorSgr(38, s.fg) +
        colorSgr(48, s.bg) +
        colorSgr(58, s.underlineColor) +
        "m";
      this.styles.set(cell.style, sgr);
    }
    return sgr;
  }

  /** One row from column 1; the cursor is already on it. Trailing blanks are erased, not written, so copies do not carry them. */
  private row(line: Row | undefined, cols: number): string {
    const cells = line?.cells ?? [];
    let end = Math.min(cols, cells.length);
    while (end > 0 && this.blank(cells[end - 1])) end--;
    let out = "";
    let style = "";
    let link = ";";
    for (let x = 0; x < end; x++) {
      const cell = cells[x];
      // The wide cell before it already covers a spacer.
      if (cell.width === 0) continue;
      const sgr = this.sgr(cell);
      if (sgr !== style) out += style = sgr;
      const target = linkTarget(cell.style.link);
      if (target !== link) {
        out += `${ESC}]8;${target}${ESC}\\`;
        link = target;
      }
      out += clean(cell.text) || " ";
    }
    if (link !== ";") out += `${ESC}]8;;${ESC}\\`;
    return out + `${ESC}[0m${ESC}[K`;
  }

  private blank(cell: Cell | undefined): boolean {
    return (
      !cell ||
      (cell.width === 1 &&
        (cell.text === " " || cell.text === "") &&
        !cell.style.link &&
        this.sgr(cell) === `${ESC}[0m`)
    );
  }

  /** Modes, palette, title and cursor: sent when changed, cursor always. */
  private state(grid: TerminalGridSnapshot): string {
    let out = "";
    const m = grid.modes;
    const modes = [
      m.applicationCursorKeys ? 1 : 0,
      m.bits & 2 ? 1 : 0,
      m.bracketedPaste ? 1 : 0,
      m.bits & 64 ? 1 : 0,
      m.mouseTracking,
      m.mouseEncoding,
      grid.cursorStyle.shape,
      grid.cursorStyle.blinking ? 1 : 0,
    ].join(",");
    if (modes !== this.modes) {
      out += `${ESC}[?1${m.applicationCursorKeys ? "h" : "l"}`;
      out += m.bits & 2 ? `${ESC}=` : `${ESC}>`;
      out += `${ESC}[?2004${m.bracketedPaste ? "h" : "l"}`;
      out += `${ESC}[?1004${m.bits & 64 ? "h" : "l"}`;
      out += `${ESC}[?9l${ESC}[?1000l${ESC}[?1002l${ESC}[?1003l${ESC}[?1005l${ESC}[?1006l`;
      const tracking = MOUSE_TRACKING[m.mouseTracking];
      if (tracking) out += `${ESC}[?${tracking}h`;
      const encoding = MOUSE_ENCODING[m.mouseEncoding];
      if (tracking && encoding) out += `${ESC}[?${encoding}h`;
      const shape = CURSOR_SHAPE[grid.cursorStyle.shape] ?? 1;
      out += `${ESC}[${grid.cursorStyle.blinking ? shape : shape + 1} q`;
      this.modes = modes;
    }
    for (let i = 0; i <= 258; i++) {
      const c = grid.colors[i];
      const value = c ? `rgb:${hex(c.r)}/${hex(c.g)}/${hex(c.b)}` : undefined;
      if (value === this.colors[i]) continue;
      this.colors[i] = value;
      const osc = i < 256 ? `4;${i};` : `${i - 246};`;
      out += value
        ? `${ESC}]${osc}${value}${ESC}\\`
        : `${ESC}]${i < 256 ? `104;${i}` : i - 146}${ESC}\\`;
    }
    const title = grid.title === null ? null : clean(grid.title).slice(0, 4096);
    if (title !== this.title) {
      out += `${ESC}]2;${title ?? ""}${ESC}\\`;
      this.title = title;
    }
    const y = Math.min(grid.rows, Math.max(1, grid.cursor.y + 1));
    const x = Math.min(grid.cols, Math.max(1, grid.cursor.x + 1));
    out += cup(y, x);
    if (m.cursorVisible) out += `${ESC}[?25h`;
    return out;
  }
}
