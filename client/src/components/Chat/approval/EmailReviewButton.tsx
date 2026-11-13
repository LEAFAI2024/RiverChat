import { Button } from '@librechat/client';
import type { MouseEventHandler } from 'react';
import EmailMark from './EmailMark';

export default function EmailReviewButton({
  label,
  disabled = false,
  onClick,
}: {
  label: string;
  disabled?: boolean;
  onClick: MouseEventHandler<HTMLButtonElement>;
}) {
  return (
    <Button
      type="button"
      variant="hyperlink"
      size="bare"
      className="w-fit max-w-full"
      aria-haspopup="dialog"
      disabled={disabled}
      onClick={onClick}
      data-testid="email-review-button"
    >
      <EmailMark className="size-8" />
      <span className="text-left">{label}</span>
    </Button>
  );
}
