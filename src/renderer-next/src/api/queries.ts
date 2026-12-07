import { QueryClient, useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { cogseedApi } from './client';
import type { ThreadFilter } from './types';

const queryOptions = {
  defaultOptions: {
    queries: {
      staleTime: 15_000,
      gcTime: 5 * 60_000,
      retry: 1,
      refetchOnWindowFocus: false,
    },
  },
};

export let queryClient = new QueryClient(queryOptions);

export function resetAccountQueries() {
  queryClient.clear();
  // Pending mutation callbacks still hold their original QueryClient.
  queryClient = new QueryClient(queryOptions);
}

export const queryKeys = {
  env: ['env'] as const,
  user: ['user'] as const,
  bots: ['personal-bots'] as const,
  spaces: ['spaces'] as const,
  threadPage: (assistantId: string, filter: ThreadFilter) => ['thread-page', assistantId, filter] as const,
  threadTasks: (assistantId: string, filter: ThreadFilter) => ['thread-tasks', assistantId, filter] as const,
  rules: (agentId: string) => ['bot-rules', agentId] as const,
  botRoutines: (agentId: string) => ['bot-routines', agentId] as const,
  allRoutines: ['all-routines'] as const,
  background: ['background-capability'] as const,
  peers: ['delegation-peers'] as const,
  agents: ['agents-directory'] as const,
  skills: ['skills-directory'] as const,
  models: ['model-authorizations'] as const,
  providers: ['model-providers'] as const,
  knowledge: (query: string) => ['knowledge', query] as const,
  knowledgeCandidates: ['knowledge-candidates'] as const,
  library: (query: string) => ['library', query] as const,
};

export function useAppEnv() {
  return useQuery({ queryKey: queryKeys.env, queryFn: cogseedApi.getEnv, staleTime: Infinity });
}

export function useUserProfile() {
  return useQuery({ queryKey: queryKeys.user, queryFn: cogseedApi.initUser, staleTime: 60_000 });
}

export function useBots(enabled = true) {
  return useQuery({ queryKey: queryKeys.bots, queryFn: cogseedApi.listBots, enabled });
}

export function useSpaces() {
  return useQuery({ queryKey: queryKeys.spaces, queryFn: cogseedApi.listSpaces });
}

export function useThreadPage(assistantId: string | null, filter: ThreadFilter) {
  return useInfiniteQuery({
    queryKey: queryKeys.threadPage(assistantId || '', filter),
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam }) => cogseedApi.getThreadPage({ assistantId: assistantId!, filter, cursor: pageParam }),
    getNextPageParam: page => page.nextCursor,
    enabled: !!assistantId,
  });
}

export function useThreadTasks(assistantId: string | null, filter: ThreadFilter) {
  return useQuery({
    queryKey: queryKeys.threadTasks(assistantId || '', filter),
    queryFn: () => cogseedApi.getThreadTasks({ assistantId: assistantId!, filter, limit: 50 }),
    enabled: !!assistantId,
  });
}

export function prefetchBotThread(assistantId: string, filter: ThreadFilter) {
  void queryClient.prefetchInfiniteQuery({
    queryKey: queryKeys.threadPage(assistantId, filter),
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam }) => cogseedApi.getThreadPage({ assistantId, filter, cursor: pageParam }),
    getNextPageParam: page => page.nextCursor,
  });
  void queryClient.prefetchQuery({
    queryKey: queryKeys.threadTasks(assistantId, filter),
    queryFn: () => cogseedApi.getThreadTasks({ assistantId, filter, limit: 50 }),
  });
}

export function useBotRules(agentId: string | null) {
  return useQuery({
    queryKey: queryKeys.rules(agentId || ''),
    queryFn: () => cogseedApi.listRules(agentId!),
    enabled: !!agentId,
  });
}

export function useBotRoutines(agentId: string | null) {
  return useQuery({
    queryKey: queryKeys.botRoutines(agentId || ''),
    queryFn: () => cogseedApi.listBotRoutines(agentId!),
    enabled: !!agentId,
  });
}

export function useAllRoutines() {
  return useQuery({ queryKey: queryKeys.allRoutines, queryFn: cogseedApi.listAllRoutines });
}

export function useBackgroundCapability() {
  return useQuery({ queryKey: queryKeys.background, queryFn: cogseedApi.getBackgroundCapability, staleTime: 30_000 });
}

export function useDelegationPeers(enabled = true) {
  return useQuery({ queryKey: queryKeys.peers, queryFn: cogseedApi.listDelegationPeers, enabled });
}

export function useAgentsDirectory() {
  return useQuery({ queryKey: queryKeys.agents, queryFn: cogseedApi.listAgents });
}

export function useSkillsDirectory(enabled = true) {
  return useQuery({ queryKey: queryKeys.skills, queryFn: cogseedApi.listSkills, enabled });
}

export function useModelAuthorizations() {
  return useQuery({ queryKey: queryKeys.models, queryFn: cogseedApi.listModelAuthorizations });
}

export function useConnectorResources(enabled = true) {
  return useQuery({ queryKey: ['connectors', 'resources'], queryFn: cogseedApi.listConnectorResources, enabled });
}

export function useConnectorPrompts(enabled = true) {
  return useQuery({ queryKey: ['connectors', 'prompts'], queryFn: cogseedApi.listConnectorPrompts, enabled });
}

export function useProviders() {
  return useQuery({ queryKey: queryKeys.providers, queryFn: cogseedApi.listProviders });
}

export function useKnowledge(query = '') {
  return useQuery({ queryKey: queryKeys.knowledge(query), queryFn: () => cogseedApi.listKnowledge(query || undefined) });
}

export function useKnowledgeCandidates() {
  return useQuery({ queryKey: queryKeys.knowledgeCandidates, queryFn: cogseedApi.listKnowledgeCandidates });
}

export function useLibraryFiles(query = '') {
  return useQuery({ queryKey: queryKeys.library(query), queryFn: () => cogseedApi.listLibrary(query || undefined) });
}

export function useCreateBotMutation() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: cogseedApi.createBot,
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: queryKeys.bots });
      void qc.invalidateQueries({ queryKey: queryKeys.agents });
    },
  });
}

export function useAddBotToShelfMutation() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: cogseedApi.addBotToShelf,
    onSuccess: () => qc.invalidateQueries({ queryKey: queryKeys.bots }),
  });
}

export function useRevokeRuleMutation(agentId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (ruleId: string) => cogseedApi.revokeRule(agentId, ruleId),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: queryKeys.rules(agentId) });
    },
  });
}

export function useReplayRoutineMutation(agentId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ routineId, plannedAtUtc }: { routineId: string; plannedAtUtc?: string }) =>
      cogseedApi.replayRoutine(routineId, plannedAtUtc),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: queryKeys.botRoutines(agentId) });
      void qc.invalidateQueries({ queryKey: queryKeys.allRoutines });
    },
  });
}
