import { lazy, Suspense } from 'react';
import type { NotesEditorProps } from './NotesEditorImpl';

// The markdown editor (@uiw/react-md-editor and its syntax highlighter) is a
// large part of the app's code and only needed once a panel with notes opens,
// so it loads then instead of with the map. Until it arrives the notes show as
// plain text.
const Impl = lazy(() => import('./NotesEditorImpl').then((m) => ({ default: m.NotesEditor })));

export function NotesEditor(props: NotesEditorProps) {
  return (
    <Suspense fallback={<div style={{ whiteSpace: 'pre-wrap' }}>{props.value}</div>}>
      <Impl {...props} />
    </Suspense>
  );
}
