import { QuestionIcon } from '../../icons';

/**
 * A small "?" beside a label: hover or focus it for the explanation (shown by
 * the global TooltipLayer), so the explanation doesn't sit on screen as text.
 */
export function HelpTip({ text }: { text: string }) {
  return (
    <span className="help-tip" data-tooltip={text} tabIndex={0} role="img" aria-label={text}>
      <QuestionIcon size={14} />
    </span>
  );
}
