import { z } from 'zod';

const inputId = z.string().trim().min(1).max(160);

export const workspaceCreationSchema = z.object({
  name: z.string().trim().min(1).max(48),
  assistantId: inputId.optional(),
  space_type: z.enum(['complex_project', 'professional_work', 'recurring_routine', 'temporary_task']).optional(),
  sustained_outcome: z.string().trim().max(200).optional(),
  instructions: z.string().trim().max(4000).optional(),
  primary_template_id: inputId.optional(),
  projectDir: z.string().trim().min(1).max(4096).optional(),
  extra_agents: z.array(inputId).max(50).optional(),
  extra_skills: z.array(inputId).max(50).optional(),
});

export type WorkspaceCreation = z.infer<typeof workspaceCreationSchema>;
