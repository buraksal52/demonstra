import type { Job, JobRequest, ReplayArtifact, Report } from '../../src/contract.ts';

export class ApiError extends Error {
  code: string;
  constructor(code: string, message: string) { super(message); this.code = code; }
}

async function call<T>(path: string, init?: RequestInit): Promise<T> {
  let response: Response;
  try { response = await fetch(`/api/v1${path}`, init); }
  catch { throw new ApiError('backend_unreachable', 'The Demonstra backend did not answer.'); }
  const body = await response.json().catch(() => null);
  if (!response.ok) throw new ApiError(body?.error?.code ?? 'backend_unreachable', body?.error?.message ?? `The backend answered HTTP ${response.status}.`);
  if (body === null) throw new ApiError('bad_response', 'The backend sent an unreadable answer.');
  return body as T;
}

export const api = {
  create: (request: JobRequest) => call<Job>('/jobs', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(request) }),
  job: (id: string) => call<Job>(`/jobs/${encodeURIComponent(id)}`),
  cancel: (id: string) => call<{ id: string }>(`/jobs/${encodeURIComponent(id)}/cancel`, { method: 'POST' }),
  report: (id: string) => call<Report>(`/jobs/${encodeURIComponent(id)}/report`),
  replay: (id: string) => call<ReplayArtifact>(`/jobs/${encodeURIComponent(id)}/replay`),
  imageUrl: (id: string, image: string) => `/api/v1/jobs/${encodeURIComponent(id)}/replay/${encodeURIComponent(image)}`,
  evidenceUrl: (id: string, image: string) => `/api/v1/jobs/${encodeURIComponent(id)}/evidence/${encodeURIComponent(image)}`,
  liveUrl: (id: string) => `/api/v1/jobs/${encodeURIComponent(id)}/live`,
  recorded: () => call<{ jobs: Job[] }>('/recorded'),
  eventsUrl: (id: string) => `/api/v1/jobs/${encodeURIComponent(id)}/events`,
};
