import { useEffect, useMemo, useState, memo } from 'react';
import { useTranslation } from 'react-i18next';
import {
  ReactFlow, ReactFlowProvider, Controls, Handle, Position,
  type Node, type Edge, type NodeProps,
} from '@xyflow/react';
import { ClockCounterClockwiseIcon, PlayIcon, PauseIcon, CaretLeftIcon, CaretRightIcon, XIcon, HouseIcon } from '../../icons';
import { useReplayStore, REPLAY_SPEEDS, REPLAY_STEP_MS, type ReplayFrame } from '../../store/replayStore';
import { useMapStore } from '../../store/mapStore';
import { replayView, type ReplaySystemView } from '../../utils/replayDiff';
import { useEscapeClose } from '../../hooks/useEscapeClose';
import '../../styles/replay.css';

// History replay over the map (map-tools-design.md, tool 7): its own
// read-only canvas showing the chain as it was, a frame per saved change, with
// a slider, play and step. New systems and links glow; ones that went show as
// faded ghosts for the step they go in.

const KNOWN_CLASSES = new Set(['c1', 'c2', 'c3', 'c4', 'c5', 'c6', 'c13', 'hs', 'ls', 'ns', 'thera', 'pochven', 'drifter']);

type RNode = Node<{ s: ReplaySystemView }, 'replay'>;

const ReplayNode = memo(function ReplayNode({ data }: NodeProps<RNode>) {
  const s = data.s;
  const cls = s.cls.toLowerCase();
  const color = KNOWN_CLASSES.has(cls) ? `var(--cv-class-${cls})` : 'var(--text-dim)';
  return (
    <div className={`replay-node replay-node--${s.state}`}>
      <Handle type="target" position={Position.Top} className="replay-node__handle" isConnectable={false} />
      <Handle type="source" position={Position.Top} className="replay-node__handle" isConnectable={false} />
      <div className="replay-node__name">
        {s.home && <HouseIcon size={11} weight="fill" />}
        <span>{s.alias || s.name}</span>
      </div>
      <div className="replay-node__meta">
        <span className="replay-node__class" style={{ color }}>{s.cls.toUpperCase()}</span>
        {s.alias && <span className="replay-node__real">{s.name}</span>}
      </div>
    </div>
  );
});
const nodeTypes = { replay: ReplayNode };

function edgeClass(l: { kind: string; mass: string | null; life: string | null; broken: boolean; state: string }): string {
  const c = ['replay-edge', `replay-edge--${l.state}`];
  if (l.kind !== 'standard') c.push('replay-edge--gate');
  if (l.mass === 'critical') c.push('replay-edge--crit');
  else if (l.mass === 'destabilized') c.push('replay-edge--reduced');
  if (l.life && ['eol', 'lessThan4h', 'lessThan1h', 'expired'].includes(l.life)) c.push('replay-edge--eol');
  if (l.broken) c.push('replay-edge--broken');
  return c.join(' ');
}

function Canvas({ frame, prev }: { frame: ReplayFrame; prev: ReplayFrame | null }) {
  const view = useMemo(() => replayView(frame, prev), [frame, prev]);
  const nodes: RNode[] = useMemo(() => view.systems.map((s) => ({
    id: s.id, type: 'replay', position: { x: s.x, y: s.y }, data: { s },
    draggable: false, selectable: false, connectable: false,
  })), [view]);
  const edges: Edge[] = useMemo(() => view.links.map((l) => ({
    id: l.id, source: l.from, target: l.to, type: 'straight', className: edgeClass(l), selectable: false,
  })), [view]);
  return (
    <ReactFlow
      nodes={nodes} edges={edges} nodeTypes={nodeTypes}
      nodesDraggable={false} nodesConnectable={false} elementsSelectable={false}
      fitView fitViewOptions={{ padding: 0.2 }} minZoom={0.1} maxZoom={2}
      proOptions={{ hideAttribution: true }}
    >
      <Controls showInteractive={false} />
    </ReactFlow>
  );
}

export function ReplayView() {
  const { t, i18n } = useTranslation();
  const activeMapId = useMapStore((s) => s.activeMapId);
  const { mapId, frames, index, playing, speed, error, close, seek, setPlaying, setSpeed, frame } = useReplayStore();
  const [shown, setShown] = useState<{ frame: ReplayFrame; prev: ReplayFrame | null } | null>(null);

  // Leaves when the map is switched under it.
  const open = !!mapId && mapId === activeMapId;
  useEffect(() => { if (mapId && mapId !== activeMapId) close(); }, [mapId, activeMapId, close]);
  useEscapeClose(close, open);

  // Fetch this frame and the one before (for what changed), then show both.
  // While the slider is being dragged, wait for it to settle before loading.
  useEffect(() => {
    if (!open || !frames?.length) return;
    let live = true;
    const load = () => {
      void Promise.all([frame(index), index > 0 ? frame(index - 1) : Promise.resolve(null)]).then(([f, p]) => {
        if (live && f) setShown({ frame: f, prev: p });
      });
      // The next batch, before playing reaches it.
      if (playing && index + 10 < frames.length) void frame(index + 10);
    };
    const id = window.setTimeout(load, playing ? 0 : 120);
    return () => { live = false; window.clearTimeout(id); };
  }, [open, frames, index, playing, frame]);

  // Playing steps forward on a timer, and stops at the end.
  useEffect(() => {
    if (!open || !playing || !frames) return;
    if (index >= frames.length - 1) { setPlaying(false); return; }
    const id = window.setTimeout(() => seek(index + 1), REPLAY_STEP_MS / speed);
    return () => window.clearTimeout(id);
  }, [open, playing, index, speed, frames, seek, setPlaying]);

  // Space plays and pauses, the arrows step (not while typing anywhere).
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement | null;
      if (el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.isContentEditable)) return;
      if (e.key === ' ') { e.preventDefault(); setPlaying(!useReplayStore.getState().playing); }
      else if (e.key === 'ArrowLeft') { e.preventDefault(); setPlaying(false); seek(useReplayStore.getState().index - 1); }
      else if (e.key === 'ArrowRight') { e.preventDefault(); setPlaying(false); seek(useReplayStore.getState().index + 1); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, seek, setPlaying]);

  const fmt = useMemo(() => new Intl.DateTimeFormat(i18n.language, {
    weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit',
  }), [i18n.language]);

  if (!open) return null;
  const info = frames?.[index];
  const counts = shown ? replayView(shown.frame, shown.prev) : null;

  return (
    <div className="replay" role="region" aria-label={t('replay.title')}>
      <div className="replay__canvas">
        {shown
          ? <ReactFlowProvider><Canvas frame={shown.frame} prev={shown.prev} /></ReactFlowProvider>
          : <div className="replay__empty">{error ? t('replay.failed') : frames?.length === 0 ? t('replay.none') : t('replay.loading')}</div>}
      </div>
      <div className="replay__badge"><ClockCounterClockwiseIcon size={14} /> {t('replay.title')} <span>{t('replay.viewOnly')}</span></div>
      <div className="replay__bar">
        <button type="button" className="icon-btn" onClick={() => { setPlaying(false); seek(index - 1); }}
          disabled={!frames || index <= 0} aria-label={t('replay.back')} data-tooltip={t('replay.back')}>
          <CaretLeftIcon size={16} weight="bold" />
        </button>
        <button type="button" className="icon-btn replay__play" onClick={() => setPlaying(!playing)}
          disabled={!frames || frames.length < 2} aria-label={playing ? t('replay.pause') : t('replay.play')}>
          {playing ? <PauseIcon size={18} weight="fill" /> : <PlayIcon size={18} weight="fill" />}
        </button>
        <button type="button" className="icon-btn" onClick={() => { setPlaying(false); seek(index + 1); }}
          disabled={!frames || index >= frames.length - 1} aria-label={t('replay.forward')} data-tooltip={t('replay.forward')}>
          <CaretRightIcon size={16} weight="bold" />
        </button>
        <input type="range" className="replay__slider" min={0} max={Math.max(0, (frames?.length ?? 1) - 1)} value={index}
          onChange={(e) => { setPlaying(false); seek(Number(e.target.value)); }}
          disabled={!frames || frames.length < 2} aria-label={t('replay.when')} />
        <div className="replay__when">
          <strong>{info ? fmt.format(new Date(info.at)) : '—'}</strong>
          <span>
            {info && t('replay.counts', { systems: info.systems, links: info.connections })}
            {counts && (counts.added > 0 || counts.gone > 0) && (
              <> ·{counts.added > 0 && <> <span className="replay__added">{t('replay.added', { count: counts.added })}</span></>}
                {counts.gone > 0 && <> <span className="replay__gone">{t('replay.gone', { count: counts.gone })}</span></>}</>
            )}
          </span>
        </div>
        <div className="replay__speeds" role="group" aria-label={t('replay.speed')}>
          {REPLAY_SPEEDS.map((s) => (
            <button key={s} type="button" className={`replay__speed${speed === s ? ' replay__speed--on' : ''}`}
              onClick={() => setSpeed(s)}>{s}×</button>
          ))}
        </div>
        <button type="button" className="icon-btn" onClick={close} aria-label={t('replay.close')} data-tooltip={t('replay.close')}>
          <XIcon size={16} weight="bold" />
        </button>
      </div>
    </div>
  );
}
