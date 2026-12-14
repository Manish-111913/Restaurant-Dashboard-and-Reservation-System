import { useQuery } from '@tanstack/react-query';
import type { PublicConfig } from '@rr/shared';
import { api } from './api';

export function useConfig() {
  return useQuery({ queryKey: ['config'], queryFn: () => api<PublicConfig>('/config'), staleTime: 60_000 });
}
