
import { useState, useEffect, useMemo } from 'react';
import { COMMUNITIES } from '../constants';
import { Community } from '../types';

export function useRegionalStore() {
  // The regions are a fixed list. Nothing mutates them: the only writer was the
  // RegionalGovernance policy editor, removed with this change because it wrote to
  // a second, independent copy of this state that no pricing path ever read.
  const communities: Community[] = COMMUNITIES;
  const [selectedRegionId, setSelectedRegionId] = useState<string>('msa-cjx');

  const selectedRegion = useMemo(() => {
    return communities.find(c => c.id === selectedRegionId) || communities[0];
  }, [selectedRegionId, communities]);

  const setRegion = (id: string) => {
    setSelectedRegionId(id);
    localStorage.setItem('gc_selected_region', id);
  };

  useEffect(() => {
    const saved = localStorage.getItem('gc_selected_region');
    if (saved && communities.some(c => c.id === saved)) {
      setSelectedRegionId(saved);
    }
  }, [communities]);

  return {
    selectedRegionId,
    selectedRegion,
    activePolicy: selectedRegion.fiscalPolicy,
    setRegion,
    allRegions: communities
  };
}
