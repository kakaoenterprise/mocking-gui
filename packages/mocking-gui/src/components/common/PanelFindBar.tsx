import { ChevronDown, ChevronUp, X } from 'lucide-react';
import { Button } from '@components/ui/Button';
import { Input } from '@components/ui/Input';
import { FIND_BAR_ATTRIBUTE } from '@constants/find';
import type { PanelFindBarProps } from '@hooks/usePanelFind';
import type { KeyboardEvent } from 'react';

const formatCount = (activeIndex: number, matchCount: number, truncated: boolean): string => {
  if (matchCount === 0) return '0/0';
  return `${activeIndex + 1}/${matchCount}${truncated ? '+' : ''}`;
};

/** Find bar shown over the top-right of the panel. Behaves like the browser find bar. */
const PanelFindBar = (props: PanelFindBarProps) => {
  const {
    inputRef,
    query,
    onQueryChange,
    activeIndex,
    matchCount,
    truncated,
    onNext,
    onPrevious,
    onClose,
  } = props;

  const handleKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    // Enter and Escape also confirm or cancel an IME composition. Leave those to the IME.
    if (event.nativeEvent.isComposing) return;
    if (event.key === 'Enter') {
      event.preventDefault();
      if (event.shiftKey) onPrevious();
      else onNext();
    } else if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      onClose();
    }
  };

  const hasMatches = matchCount > 0;

  return (
    <div
      {...{ [FIND_BAR_ATTRIBUTE]: '' }}
      role="search"
      aria-label="Find in panel"
      className="absolute right-6 top-16 z-[60] flex items-center gap-1 rounded-lg border border-slate-200 bg-panel p-1.5 shadow-lg"
    >
      <Input
        ref={inputRef}
        aria-label="Find in panel"
        placeholder="Find in panel"
        className="h-8 w-60 rounded-md bg-white"
        value={query}
        onChange={event => onQueryChange(event.target.value)}
        onKeyDown={handleKeyDown}
      />
      <span
        data-testid="find-count"
        aria-live="polite"
        className="min-w-11 px-1 text-center text-xs tabular-nums text-slate-500"
      >
        {query ? formatCount(activeIndex, matchCount, truncated) : ''}
      </span>
      <div className="flex items-center">
        <Button
          type="button"
          variant="ghost"
          size="icon"
          className="h-7 w-7"
          aria-label="Previous match"
          title="Previous match (Shift+Enter)"
          disabled={!hasMatches}
          onClick={onPrevious}
        >
          <ChevronUp />
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="icon"
          className="h-7 w-7"
          aria-label="Next match"
          title="Next match (Enter)"
          disabled={!hasMatches}
          onClick={onNext}
        >
          <ChevronDown />
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="icon"
          className="h-7 w-7"
          aria-label="Close find"
          title="Close (Esc)"
          onClick={onClose}
        >
          <X />
        </Button>
      </div>
    </div>
  );
};

export default PanelFindBar;
