import type { MouseEvent } from "react";
import {
  ChevronDown, Download, FilePlus2, FolderOpen, Layers3, Library,
  Maximize2, PackageOpen, Printer, RotateCcw, Trash2
} from "lucide-react";

type Page = "workspace" | "devices";
type WorkspaceTab = "prepare" | "preview";
type ExportFile = { url: string; name: string } | null;

type Props = {
  page: Page;
  tab: WorkspaceTab;
  previewReady: boolean;
  engine: string;
  engineReady: boolean;
  busy: boolean;
  loadingSample: boolean;
  slicingEnabled: boolean;
  hasModel: boolean;
  exportFile: ExportFile;
  onImport: () => void;
  onSamples: () => void;
  onSlice: () => void;
  onClearModel: () => void;
  onFitView: () => void;
  onSelectTab: (tab: WorkspaceTab) => void;
  onSelectDevices: () => void;
};

function closeMenu(event: MouseEvent<HTMLElement>) {
  event.currentTarget.closest("details")?.removeAttribute("open");
}

export default function PancakeTopBar({
  page, tab, previewReady, engine, engineReady, busy, loadingSample,
  slicingEnabled, hasModel, exportFile, onImport, onSamples, onSlice,
  onClearModel, onFitView, onSelectTab, onSelectDevices
}: Props) {
  const workspace = page === "workspace";
  return (
    <header className="pancake-header">
      <div className="pancake-menubar">
        <div className="pancake-menubar-inner">
          <div className="pancake-brand" aria-label="PancakeSlicer">
            <span className="pancake-brand-mark"><Layers3 size={17} strokeWidth={2.2} /></span>
            <span className="pancake-brand-name">PancakeSlicer</span>
            <span className="pancake-brand-edition">AD5M Web</span>
          </div>
          <nav className="pancake-menu-strip" aria-label="Application menu">
            <details className="pancake-menu">
              <summary>File <ChevronDown size={11} /></summary>
              <div className="pancake-menu-popover">
                <button type="button" disabled={!workspace || busy || loadingSample} onClick={(event) => { closeMenu(event); onImport(); }}>
                  <FilePlus2 size={15} /> Import model…
                  <span className="pancake-shortcut">Ctrl+I</span>
                </button>
                <button type="button" disabled={!workspace || busy} onClick={(event) => { closeMenu(event); onSamples(); }}>
                  <Library size={15} /> Sample library
                </button>
                <a href={exportFile?.url} download={exportFile?.name} aria-disabled={!workspace || !exportFile || busy} onClick={(event) => {
                  if (!workspace || !exportFile || busy) event.preventDefault();
                  closeMenu(event);
                }}>
                  <Download size={15} /> Export G-code
                  <span className="pancake-shortcut">Ctrl+G</span>
                </a>
              </div>
            </details>
            <details className="pancake-menu">
              <summary>Edit <ChevronDown size={11} /></summary>
              <div className="pancake-menu-popover">
                <button type="button" disabled={!workspace || !hasModel || busy} onClick={(event) => { closeMenu(event); onClearModel(); }}>
                  <Trash2 size={15} /> Clear build plate
                </button>
                <button type="button" disabled={!workspace || busy} onClick={(event) => { closeMenu(event); onFitView(); }}>
                  <Maximize2 size={15} /> Fit model in view
                </button>
              </div>
            </details>
          </nav>
          <div className={engineReady ? "pancake-engine ready" : "pancake-engine"} title={engine}>
            <span className="pancake-engine-dot" />
            <span>{engineReady ? "Slicer ready" : engine || "Checking slicer…"}</span>
          </div>
        </div>
      </div>
      <div className="pancake-tabbar">
        <nav className="pancake-page-tabs" aria-label="Workspace pages">
          <button type="button" className={workspace && tab === "prepare" ? "active" : ""} aria-current={workspace && tab === "prepare" ? "page" : undefined}
            onClick={() => onSelectTab("prepare")}>
            <PackageOpen size={15} /> Prepare
          </button>
          <button type="button" className={workspace && tab === "preview" ? "active" : ""} aria-current={workspace && tab === "preview" ? "page" : undefined}
            disabled={!previewReady} onClick={() => onSelectTab("preview")}>
            <RotateCcw size={15} /> Preview
          </button>
          <button type="button" className={!workspace ? "active" : ""} aria-current={!workspace ? "page" : undefined}
            onClick={onSelectDevices}>
            <Printer size={15} /> Devices
          </button>
        </nav>
        {workspace && <div className="pancake-header-actions">
          <button type="button" className="pancake-action" disabled={busy || loadingSample} onClick={onImport} title="Import model" aria-label="Import model">
            <FolderOpen size={15} /><span>Import</span>
          </button>
          <button type="button" className="pancake-action" disabled={busy} onClick={onSamples} title="Open sample library" aria-label="Open sample library">
            <Library size={15} /><span>Samples</span>
          </button>
          {exportFile && <a className="pancake-action pancake-export" href={exportFile.url} download={exportFile.name} title="Download G-code">
            <Download size={15} /><span>Export</span>
          </a>}
          <button type="button" className="pancake-slice" disabled={!slicingEnabled} onClick={onSlice}>
            <Layers3 size={15} /><span>{busy ? "Slicing…" : "Slice plate"}</span>
          </button>
        </div>}
      </div>
    </header>
  );
}
