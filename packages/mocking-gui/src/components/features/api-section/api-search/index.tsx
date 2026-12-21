import SearchInput from '@components/common/SearchInput';
import { ItemContent } from '@components/ui/Item';
import { useHandlerStore } from '@store/useHandlerStore';

import SearchFilterBar from './SearchFilterBar';
import type { RefObject } from 'react';

type APISearchProps = {
  defaultSearchValue?: string;
  onChangeSearchValue: (value: string) => void;
  methodFilter: string;
  onChangeMethodFilter: (value: string) => void;
  isActiveOnly: boolean;
  onToggleActiveOnly: () => void;
  /** The API list, searched by the input's find controls. */
  findScopeRef?: RefObject<HTMLElement | null>;
};

const APISearch = (props: APISearchProps) => {
  const {
    defaultSearchValue = '',
    onChangeSearchValue,
    methodFilter,
    onChangeMethodFilter,
    isActiveOnly,
    onToggleActiveOnly,
    findScopeRef,
  } = props;

  const resetAllHandlerConfigs = useHandlerStore(state => state.resetAllHandlerConfigs);

  const handleResetFilter = () => {
    onChangeSearchValue('');
    onChangeMethodFilter('ALL');
    if (isActiveOnly) {
      onToggleActiveOnly();
    }
    resetAllHandlerConfigs();
  };

  return (
    <section className="sticky top-0 z-50 bg-panel py-1" aria-label="API search filters">
      <ItemContent className="flex-col gap-3">
        <SearchInput
          value={defaultSearchValue}
          onChange={onChangeSearchValue}
          placeholder="Search APIs by method, name or url"
          findScopeRef={findScopeRef}
        />
        <SearchFilterBar
          methodFilter={methodFilter}
          isActiveOnly={isActiveOnly}
          onChangeMethodFilter={onChangeMethodFilter}
          onToggleActiveOnly={onToggleActiveOnly}
          onReset={handleResetFilter}
        />
      </ItemContent>
    </section>
  );
};

export default APISearch;
