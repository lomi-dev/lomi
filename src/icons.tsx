import { forwardRef, useSyncExternalStore } from "react";
import * as Lucide from "lucide-react";
import type { LucideIcon, LucideProps } from "lucide-react";
import { effectiveTheme, subscribeTheme } from "./theme/runtime";
import { productIcons } from "./theme/product-icons";
import { productIconDefinition } from "./theme/icon-theme";
import { IconGlyph } from "./theme/IconGlyph";

function product(name: keyof typeof productIcons, Fallback: LucideIcon) {
  const Component = forwardRef<
    SVGSVGElement,
    LucideProps & { iconId?: string }
  >(function ProductIcon({ iconId, size = 24, ...props }, ref) {
    const theme = useSyncExternalStore(
      subscribeTheme,
      effectiveTheme,
    ).productIcons;
    const selected =
      theme &&
      productIconDefinition(
        theme.data,
        iconId ? [iconId, ...productIcons[name]] : productIcons[name],
      );
    if (!theme || !selected)
      return <Fallback ref={ref} size={size} {...props} />;
    return (
      <svg
        ref={ref}
        width={size}
        height={size}
        viewBox="0 0 24 24"
        fill="currentColor"
        aria-hidden="true"
        {...props}
        className={`lucide product-icon ${props.className ?? ""}`}
        data-product-icon={selected.id}
      >
        <IconGlyph
          theme={theme}
          definition={selected.definition}
          size={size}
          product
        />
      </svg>
    );
  });
  return Component;
}

export const ArrowDown = product("ArrowDown", Lucide.ArrowDown);
export const ArrowLeft = product("ArrowLeft", Lucide.ArrowLeft);
export const ArrowRight = product("ArrowRight", Lucide.ArrowRight);
export const ArrowUp = product("ArrowUp", Lucide.ArrowUp);
export const Camera = product("Camera", Lucide.Camera);
export const CaseSensitive = product("CaseSensitive", Lucide.CaseSensitive);
export const Check = product("Check", Lucide.Check);
export const ChevronDown = product("ChevronDown", Lucide.ChevronDown);
export const ChevronLeft = product("ChevronLeft", Lucide.ChevronLeft);
export const ChevronRight = product("ChevronRight", Lucide.ChevronRight);
export const ChevronsDownUp = product("ChevronsDownUp", Lucide.ChevronsDownUp);
export const ChevronsUpDown = product("ChevronsUpDown", Lucide.ChevronsUpDown);
export const CircleAlert = product("CircleAlert", Lucide.CircleAlert);
export const Circle = product("Circle", Lucide.Circle);
export const Code = product("Code", Lucide.Code);
export const Columns2 = product("Columns2", Lucide.Columns2);
export const Command = product("Command", Lucide.Command);
export const Copy = product("Copy", Lucide.Copy);
export const Download = product("Download", Lucide.Download);
export const Ellipsis = product("Ellipsis", Lucide.Ellipsis);
export const ExternalLink = product("ExternalLink", Lucide.ExternalLink);
export const Eye = product("Eye", Lucide.Eye);
export const EyeOff = product("EyeOff", Lucide.EyeOff);
export const File = product("File", Lucide.File);
export const FileCode = product("FileCode", Lucide.FileCode);
export const FileDiff = product("FileDiff", Lucide.FileDiff);
export const FileJson = product("FileJson", Lucide.FileJson);
export const FilePlus2 = product("FilePlus2", Lucide.FilePlus2);
export const FileText = product("FileText", Lucide.FileText);
export const Gauge = product("Gauge", Lucide.Gauge);
export const Folder = product("Folder", Lucide.Folder);
export const FolderGit2 = product("FolderGit2", Lucide.FolderGit2);
export const FolderOpen = product("FolderOpen", Lucide.FolderOpen);
export const FolderPlus = product("FolderPlus", Lucide.FolderPlus);
export const GitBranch = product("GitBranch", Lucide.GitBranch);
export const Archive = product("Archive", Lucide.Archive);
export const CloudUpload = product("CloudUpload", Lucide.CloudUpload);
export const GitMerge = product("GitMerge", Lucide.GitMerge);
export const Tag = product("Tag", Lucide.Tag);
export const GitCommitHorizontal = product(
  "GitCommitHorizontal",
  Lucide.GitCommitHorizontal,
);
export const Globe = product("Globe", Lucide.Globe);
export const History = product("History", Lucide.History);
export const Import = product("Import", Lucide.Import);
export const Info = product("Info", Lucide.Info);
export const Keyboard = product("Keyboard", Lucide.Keyboard);
export const Layers = product("Layers", Lucide.Layers);
export const Link = product("Link", Lucide.Link);
export const Lock = product("Lock", Lucide.Lock);
export const LayoutGrid = product("LayoutGrid", Lucide.LayoutGrid);
export const ListX = product("ListX", Lucide.ListX);
export const ListPlus = product("ListPlus", Lucide.ListPlus);
export const Maximize2 = product("Maximize2", Lucide.Maximize2);
export const Menu = product("Menu", Lucide.Menu);
export const Minimize2 = product("Minimize2", Lucide.Minimize2);
export const Minus = product("Minus", Lucide.Minus);
export const Monitor = product("Monitor", Lucide.Monitor);
export const Moon = product("Moon", Lucide.Moon);
export const Palette = product("Palette", Lucide.Palette);
export const PanelLeft = product("PanelLeft", Lucide.PanelLeft);
export const PanelRight = product("PanelRight", Lucide.PanelRight);
export const Pencil = product("Pencil", Lucide.Pencil);
export const Pin = product("Pin", Lucide.Pin);
export const PinOff = product("PinOff", Lucide.PinOff);
export const Play = product("Play", Lucide.Play);
export const Plus = product("Plus", Lucide.Plus);
export const Power = product("Power", Lucide.Power);
export const Puzzle = product("Puzzle", Lucide.Puzzle);
export const Redo2 = product("Redo2", Lucide.Redo2);
export const RefreshCw = product("RefreshCw", Lucide.RefreshCw);
export const Regex = product("Regex", Lucide.Regex);
export const RotateCcw = product("RotateCcw", Lucide.RotateCcw);
export const RotateCw = product("RotateCw", Lucide.RotateCw);
export const Save = product("Save", Lucide.Save);
export const Search = product("Search", Lucide.Search);
export const Settings = product("Settings", Lucide.Settings);
export const ShieldAlert = product("ShieldAlert", Lucide.ShieldAlert);
export const ShieldCheck = product("ShieldCheck", Lucide.ShieldCheck);
export const Smartphone = product("Smartphone", Lucide.Smartphone);
export const Square = product("Square", Lucide.Square);
export const SquareArrowRight = product(
  "SquareArrowRight",
  Lucide.SquareArrowRight,
);
export const SquareDot = product("SquareDot", Lucide.SquareDot);
export const Paperclip = product("Paperclip", Lucide.Paperclip);
export const Star = product("Star", Lucide.Star);
export const SquareMinus = product("SquareMinus", Lucide.SquareMinus);
export const SquarePlus = product("SquarePlus", Lucide.SquarePlus);
export const Sun = product("Sun", Lucide.Sun);
export const Terminal = product("Terminal", Lucide.Terminal);
export const Trash2 = product("Trash2", Lucide.Trash2);
export const TriangleAlert = product("TriangleAlert", Lucide.TriangleAlert);
export const Undo2 = product("Undo2", Lucide.Undo2);
export const WholeWord = product("WholeWord", Lucide.WholeWord);
export const WrapText = product("WrapText", Lucide.WrapText);
export const X = product("X", Lucide.X);

export const Bell = Lucide.Bell;
export const Mic = Lucide.Mic;
export const GripVertical = Lucide.GripVertical;
export const MicOff = Lucide.MicOff;
export const LoaderCircle = Lucide.LoaderCircle;
export const Lightbulb = Lucide.Lightbulb;
export const MessageSquare = Lucide.MessageSquare;
export const Send = Lucide.Send;
export const Github = Lucide.createLucideIcon("Github", [
  [
    "path",
    {
      d: "M9 19c-4.3 1.3-4.3-2.2-6-2.7m12 5v-3.9a3.4 3.4 0 0 0-.9-2.7c3-.3 6.2-1.5 6.2-6.9a5.4 5.4 0 0 0-1.5-3.7A5 5 0 0 0 18.7.4S17.5 0 15 1.8a13.4 13.4 0 0 0-7 0C5.5 0 4.3.4 4.3.4a5 5 0 0 0-.1 3.7 5.4 5.4 0 0 0-1.5 3.8c0 5.3 3.2 6.5 6.2 6.8a3.4 3.4 0 0 0-.9 2.7v3.9",
      key: "mark",
    },
  ],
]);
