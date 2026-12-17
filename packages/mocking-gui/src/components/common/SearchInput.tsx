import { useRef } from 'react';

import { Search, X } from 'lucide-react';

import { Input } from '@components/ui/Input';

type SearchInputProps = {
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  'aria-label'?: string;
};

const SearchInput = (props: SearchInputProps) => {
  const { value, onChange, placeholder, 'aria-label': ariaLabel } = props;
  const inputRef = useRef<HTMLInputElement>(null);

  const handleClear = () => {
    onChange('');
    inputRef.current?.focus();
  };

  return (
    <div className="relative h-10 flex-1">
      <Search className="absolute left-3 inset-y-0 my-auto h-4 w-4 text-slate-400 pointer-events-none" />
      <Input
        ref={inputRef}
        placeholder={placeholder}
        aria-label={ariaLabel}
        className="pl-9 pr-10 h-10 rounded-xl bg-white border-slate-200"
        value={value}
        onChange={e => onChange(e.target.value)}
      />
      {value !== '' && (
        <button
          type="button"
          aria-label="Clear search"
          title="Clear search"
          onClick={handleClear}
          className="absolute right-2 inset-y-0 my-auto flex h-6 w-6 items-center justify-center rounded-md text-slate-400 transition-colors hover:bg-slate-100 hover:text-slate-600 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
        >
          <X className="h-4 w-4" />
        </button>
      )}
    </div>
  );
};
export default SearchInput;
