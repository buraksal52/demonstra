import { useEffect, useState } from 'react';
import { api, ApiError } from './api.ts';
import type { Job, JobEvent, JobStatus, ReplayArtifact, Report, Stage } from '../../src/contract.ts';

const TERMINAL: JobStatus[] = ['completed', 'failed', 'cancelled', 'timed_out'];
export const isTerminal = (status: JobStatus) => TERMINAL.includes(status);

export interface JobView {
  job: Job | null; events: JobEvent[]; stage: Stage | null; status: JobStatus | null;
  report: Report | null; replay: ReplayArtifact | null; error: ApiError | null; reconnecting: boolean;
  resultsError: string | null; replayError: ApiError | null; replayLoading: boolean;
}
const EMPTY: JobView = { job: null, events: [], stage: null, status: null, report: null, replay: null, error: null, reconnecting: false, resultsError: null, replayError: null, replayLoading: false };

/** Everything shown for a job comes from its own id: status, live events, and, once completed, report and replay. */
export function useJob(id: string): JobView {
  const [view, setView] = useState<JobView>(EMPTY);

  useEffect(() => {
    let closed = false;
    let source: EventSource | null = null;
    let poll: number | undefined;
    const update = (patch: Partial<JobView> | ((old: JobView) => Partial<JobView>)) => {
      if (!closed) setView((old) => ({ ...old, ...(typeof patch === 'function' ? patch(old) : patch) }));
    };
    setView(EMPTY);

    const finish = async () => {
      source?.close(); window.clearInterval(poll);
      try {
        const job = await api.job(id);
        update({ job, status: job.status, reconnecting: false });
        if (job.status !== 'completed') return;
        // Load artifacts independently so a slow or unavailable replay cannot delay the report.
        void api.report(id).then((report) => update({ report, resultsError: null }))
          .catch((error) => update({ report: null, resultsError: error instanceof Error ? error.message : 'The report could not be loaded.' }));
        update({ replayLoading: true, replayError: null });
        void api.replay(id).then((replay) => update({ replay, replayError: null, replayLoading: false }))
          .catch((error) => update({ replay: null, replayError: error instanceof ApiError ? error : new ApiError('replay_unavailable', 'The replay could not be loaded.'), replayLoading: false }));
      } catch (error) { update({ error: error as ApiError }); }
    };

    const onEvent = (message: MessageEvent<string>) => {
      let event: JobEvent;
      try { event = JSON.parse(message.data); } catch { return; }
      update((old) => old.events.some((e) => e.seq === event.seq) ? {} : {
        events: [...old.events, event],
        stage: event.type === 'stage' ? (event.payload.stage as Stage) : old.stage,
        status: event.type === 'status' ? (event.payload.status as JobStatus) : old.status,
        reconnecting: false,
      });
      if (event.type === 'status' && isTerminal(event.payload.status as JobStatus)) void finish();
    };

    api.job(id).then((job) => {
      if (closed) return;
      update({ job, status: job.status, stage: job.stage });
      source = new EventSource(api.eventsUrl(id));
      for (const type of ['status', 'stage', 'progress', 'action', 'warning']) source.addEventListener(type, onEvent as EventListener);
      source.onerror = () => update((old) => ({ reconnecting: !old.status || !isTerminal(old.status) }));
      // Fallback in case the stream cannot be re-established.
      poll = window.setInterval(() => { api.job(id).then((next) => { if (isTerminal(next.status)) void finish(); }).catch(() => update({ reconnecting: true })); }, 4000);
      if (isTerminal(job.status)) void api.job(id).then(() => window.setTimeout(() => void finish(), 300));
    }).catch((error: ApiError) => update({ error }));

    return () => { closed = true; source?.close(); window.clearInterval(poll); };
  }, [id]);

  return view;
}
