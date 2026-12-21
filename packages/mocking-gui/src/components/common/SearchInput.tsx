import { type KeyboardEvent, type RefObject, useContext, useEffect, useRef } from 'react';

import { ChevronDown, ChevronUp, Search, X } from 'lucide-react';

import { PanelFindContext } from '@components/common/panelFindContext';
import { Input } from '@components/ui/Input';
import { FIND_EXCLUDE_ATTRIBUTE } from '@constants/find';
import { useFindMatches } from '@hooks/useFindMatches';
import { getStickyAncestorBottom } from '@utils/common/scrollRangeIntoView';

type SearchInputProps = {
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  'aria-label'?: string;
  /**
   * The list this input filters. When set, the input also works as the panel's find bar:
   * the query is highlighted in the list, Enter / Shift+Enter step through the matches,
   * and Cmd+F / Ctrl+F focuses this input while it is mounted.
   */
  findScopeRef?: RefObject<HTMLElement | null>;
};

const formatCount = (activeIndex: number, matchCount: number, truncated: boolean): string =>
  `${activeIndex + 1}/${matchCount}${truncated ? '+' : ''}`;

const isFindExcluded = (element: Element): boolean => element.hasAttribute(FIND_EXCLUDE_ATTRIBUTE);

const iconButtonClass =
  'flex h-6 w-6 items-center justify-center rounded-md text-slate-400 transition-colors hover:bg-slate-100 hover:text-slate-600 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-40';

/** Keeps focus in the input when a button is clicked, so typing and Enter keep working. */
const keepInputFocus = (event: { preventDefault: () => void }) => event.preventDefault();

const SearchInput = (props: SearchInputProps) => {
  const { value, onChange, placeholder, 'aria-label': ariaLabel, findScopeRef } = props;
  const inputRef = useRef<HTMLInputElement>(null);
  const wrapperRef = useRef<HTMLDivElement>(null);
  const noScopeRef = useRef<HTMLElement>(null);
  const findContext = useContext(PanelFindContext);

  const isFindEnabled = findScopeRef != null;
  // The list filters trim the keyword, so the highlights do too.
  const findQuery = value.trim();
  const { matchCount, truncated, activeIndex, step } = useFindMatches(
    findScopeRef ?? noScopeRef,
    findQuery,
    {
      enabled: isFindEnabled && findQuery !== '',
      isExcluded: isFindExcluded,
      scrollBoundaryRef: findContext?.rootRef,
      // Typing filters the list, which already puts the results at the top. Scroll on Enter only.
      scrollOnQueryChange: false,
      getObscuredTop: () => getStickyAncestorBottom(wrapperRef.current),
    },
  );

  const stepRef = useRef(step);
  useEffect(() => {
    stepRef.current = step;
  });

  // Take over Cmd+F / Cmd+G from the floating find bar while this tab is shown.
  useEffect(() => {
    if (!isFindEnabled || !findContext) return;
    return findContext.registerTarget({
      focus: () => {
        inputRef.current?.focus();
        inputRef.current?.select();
      },
      step: direction => stepRef.current(direction),
    });
  }, [isFindEnabled, findContext]);

  const handleClear = () => {
    onChange('');
    inputRef.current?.focus();
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    // Enter and Escape also confirm or cancel an IME composition. Leave those to the IME.
    if (event.nativeEvent.isComposing) return;
    if (event.key === 'Enter' && isFindEnabled) {
      event.preventDefault();
      step(event.shiftKey ? -1 : 1);
    } else if (event.key === 'Escape' && value !== '') {
      event.preventDefault();
      event.stopPropagation();
      onChange('');
    }
  };

  const showFindControls = isFindEnabled && findQuery !== '';
  const hasMatches = matchCount > 0;

  return (
    <div ref={wrapperRef} className="relative h-10 flex-1">
      <Search className="absolute left-3 inset-y-0 my-auto h-4 w-4 text-slate-400 pointer-events-none" />
      <Input
        ref={inputRef}
        placeholder={placeholder}
        aria-label={ariaLabel}
        className={`pl-9 ${showFindControls ? 'pr-36' : 'pr-10'} h-10 rounded-xl bg-white border-slate-200`}
        value={value}
        onChange={e => onChange(e.target.value)}
        onKeyDown={handleKeyDown}
      />
      {value !== '' && (
        <div className="absolute right-2 inset-y-0 my-auto flex h-6 items-center gap-0.5">
          {showFindControls && (
            <>
              <span
                data-testid="search-match-count"
                aria-live="polite"
                className="min-w-10 px-1 text-center text-xs tabular-nums text-slate-500"
              >
                {/* A filter can match text the list does not show (a full URL, a collapsed API),
                    so no count is better than a 0/0 next to visible results. */}
                {hasMatches ? formatCount(activeIndex, matchCount, truncated) : ''}
              </span>
              <button
                type="button"
                aria-label="Previous match"
                title="Previous match (Shift+Enter)"
                disabled={!hasMatches}
                onMouseDown={keepInputFocus}
                onClick={() => step(-1)}
                className={iconButtonClass}
              >
                <ChevronUp className="h-4 w-4" />
              </button>
              <button
                type="button"
                aria-label="Next match"
                title="Next match (Enter)"
                disabled={!hasMatches}
                onMouseDown={keepInputFocus}
                onClick={() => step(1)}
                className={iconButtonClass}
              >
                <ChevronDown className="h-4 w-4" />
              </button>
              <span aria-hidden className="mx-0.5 h-4 w-px bg-slate-200" />
            </>
          )}
          <button
            type="button"
            aria-label="Clear search"
            title="Clear search (Esc)"
            onClick={handleClear}
            className={iconButtonClass}
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      )}
    </div>
  );
};
export default SearchInput;
