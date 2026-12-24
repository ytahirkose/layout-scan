/** Styles inside the HUD's shadow root. */
export const HUD_STYLES: string = `
[hidden] {
  display: none !important;
}
:host {
  all: initial;
  font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
}
.ls-highlights,
.ls-hover-layer {
  position: fixed;
  inset: 0;
  pointer-events: none;
  z-index: 2147483645;
  overflow: hidden;
}
.ls-hover-layer {
  z-index: 2147483646;
}
.ls-box {
  position: fixed;
  pointer-events: none;
  box-sizing: border-box;
  border-radius: 3px;
}
.ls-box-overflow {
  border: 2px solid #ef4444;
  background: rgba(239, 68, 68, 0.08);
}
.ls-box-sticky {
  border: 2px dashed #f59e0b;
  background: rgba(245, 158, 11, 0.08);
}
.ls-box-stacking {
  border: 2px solid #a855f7;
  background: rgba(168, 85, 247, 0.08);
}
.ls-box-inspect-target {
  border: 2px solid #a855f7;
  background: rgba(168, 85, 247, 0.14);
  box-shadow: 0 0 0 1px rgba(168, 85, 247, 0.45);
}
.ls-box-inspect-trap {
  border: 2px dashed #f59e0b;
  background: rgba(245, 158, 11, 0.1);
}
.ls-hover-box {
  position: fixed;
  pointer-events: none;
  box-sizing: border-box;
  border: 2px dashed #38bdf8;
  background: rgba(56, 189, 248, 0.1);
  border-radius: 3px;
}
.ls-hover-label {
  position: fixed;
  pointer-events: none;
  background: rgba(15, 23, 42, 0.94);
  color: #e0f2fe;
  border: 1px solid rgba(56, 189, 248, 0.55);
  border-radius: 4px;
  padding: 2px 6px;
  font-size: 10px;
  line-height: 14px;
  white-space: nowrap;
  z-index: 2147483646;
}
.ls-tag {
  position: absolute;
  top: -18px;
  left: 0;
  padding: 1px 5px;
  font-size: 10px;
  line-height: 14px;
  font-weight: 700;
  color: #fff;
  border-radius: 3px;
  white-space: nowrap;
}
.ls-tag-overflow { background: #dc2626; }
.ls-tag-sticky { background: #d97706; }
.ls-tag-stacking { background: #9333ea; }
.ls-tag-inspect-target { background: #9333ea; }
.ls-tag-inspect-trap { background: #d97706; }
.ls-cls-svg {
  position: fixed;
  inset: 0;
  width: 100vw;
  height: 100vh;
  pointer-events: none;
}
.ls-cls-badge {
  position: fixed;
  pointer-events: none;
  background: rgba(14, 116, 144, 0.95);
  color: #ecfeff;
  border: 1px solid #38bdf8;
  border-radius: 4px;
  padding: 1px 5px;
  font-size: 10px;
  line-height: 14px;
  font-weight: 700;
  white-space: nowrap;
}
.ls-panel {
  position: fixed;
  right: 16px;
  bottom: 16px;
  z-index: 2147483647;
  box-sizing: border-box;
  width: 374px;
  max-width: calc(100vw - 32px);
  background: rgba(15, 23, 42, 0.96);
  color: #f8fafc;
  border: 1px solid rgba(148, 163, 184, 0.28);
  border-radius: 10px;
  box-shadow: 0 12px 32px rgba(0, 0, 0, 0.45);
  padding: 10px 12px;
  font-size: 12px;
  line-height: 1.4;
  pointer-events: auto;
}
.ls-panel-pill {
  width: auto;
  padding: 6px 12px;
  border-radius: 999px;
}
.ls-pill-btn {
  appearance: none;
  background: transparent;
  border: none;
  color: #f8fafc;
  font-family: inherit;
  font-size: 11px;
  font-weight: 700;
  display: flex;
  align-items: center;
  gap: 8px;
  cursor: pointer;
  padding: 0;
}
.ls-dot {
  width: 8px;
  height: 8px;
  border-radius: 999px;
  display: inline-block;
}
.ls-dot-ok { background: #4ade80; }
.ls-dot-danger { background: #f87171; }
.ls-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 8px;
}
.ls-header-controls {
  display: flex;
  align-items: center;
  gap: 4px;
}
.ls-title {
  font-weight: 700;
  font-size: 12px;
  letter-spacing: 0.02em;
  color: #38bdf8;
}
.ls-badges {
  display: grid;
  grid-template-columns: repeat(4, 1fr);
  gap: 6px;
  margin-bottom: 8px;
}
.ls-badge {
  background: rgba(30, 41, 59, 0.9);
  border: 1px solid rgba(148, 163, 184, 0.2);
  border-radius: 6px;
  padding: 4px 6px;
  text-align: center;
}
.ls-badge-label {
  display: block;
  font-size: 9px;
  color: #94a3b8;
  text-transform: uppercase;
}
.ls-badge-val {
  font-size: 12px;
  font-weight: 700;
}
.ls-val-danger { color: #f87171; }
.ls-val-ok { color: #4ade80; }
.ls-actions {
  display: flex;
  gap: 6px;
  flex-wrap: wrap;
}
.ls-btn {
  appearance: none;
  border: 1px solid rgba(148, 163, 184, 0.3);
  background: #1e293b;
  color: #f8fafc;
  border-radius: 6px;
  padding: 5px 8px;
  font-size: 11px;
  font-family: inherit;
  cursor: pointer;
}
.ls-btn:hover { background: #334155; }
.ls-btn-active {
  background: #7c3aed;
  border-color: #a855f7;
  color: #fff;
}
.ls-btn-primary {
  background: #0284c7;
  border-color: #38bdf8;
  color: #fff;
}
.ls-inspect-card {
  margin-top: 8px;
  padding: 8px;
  background: rgba(2, 6, 23, 0.78);
  border: 1px solid rgba(168, 85, 247, 0.45);
  border-radius: 6px;
  font-size: 11px;
  word-break: break-word;
  max-height: 180px;
  overflow-y: auto;
}
.ls-inspect-card strong { color: #e879f9; }
.ls-chain-note {
  margin-top: 4px;
  color: #cbd5e1;
  font-size: 10px;
}
.ls-icon-btn {
  background: transparent;
  border: none;
  color: #94a3b8;
  cursor: pointer;
  font-size: 14px;
  line-height: 1;
  padding: 2px 5px;
  border-radius: 4px;
}
.ls-icon-btn:hover {
  color: #f8fafc;
  background: rgba(148, 163, 184, 0.16);
}
`;
