import type { MouseEventHandler } from 'react';
import { Button } from '@librechat/client';
import EmailMark from '~/components/Leaf/Email/Mark';

export default function EmailReviewButton({
  label,
  disabled = false,
  onClick,
  testId = 'email-review-button',
}: {
  label: string;
  disabled?: boolean;
  onClick: MouseEventHandler<HTMLButtonElement>;
  testId?: string;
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
      data-testid={testId}
    >
      <EmailMark className="size-8" />
      <span className="text-left">{label}</span>
    </Button>
  );
}
