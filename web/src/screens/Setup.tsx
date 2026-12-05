import { useState, type FormEvent } from 'react';
import { api, ApiError } from '../api.ts';
import { MON, navigate, Shell, Stepper } from '../ui.tsx';
import type { JobRequest } from '../../../src/contract.ts';

const ADDRESS = /^0x[0-9a-fA-F]{40}$/;

export function urlProblem(value: string): string | null {
  if (!value.trim()) return 'Enter a URL first.';
  let url: URL;
  try { url = new URL(value.trim()); } catch { return 'This does not look like a URL. Include https://.'; }
  return url.protocol === 'http:' || url.protocol === 'https:' ? null : 'Only HTTP(S) URLs are supported.';
}

export function Setup() {
  const [url, setUrl] = useState('');
  const [applicationType, setApplicationType] = useState<'unknown' | 'web3' | 'web2'>('unknown');
  const [networkFamily, setNetworkFamily] = useState<'unknown' | 'evm' | 'non_evm'>('unknown');
  const [chainId, setChainId] = useState('');
  const [addresses, setAddresses] = useState('');
  const [problem, setProblem] = useState<{ title: string; text: string } | null>(null);
  const [sending, setSending] = useState(false);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (sending) return;
    const invalid = urlProblem(url);
    if (invalid) return setProblem({ title: 'Invalid URL', text: invalid });
    const list = addresses.split(/[\s,]+/).filter(Boolean);
    if (list.length > 5 || list.some((item) => !ADDRESS.test(item))) return setProblem({ title: 'Check addresses', text: 'Enter at most five addresses, each 0x followed by 40 hex characters.' });
    if (chainId.trim() && !/^[1-9]\d{0,9}$/.test(chainId.trim())) return setProblem({ title: 'Check chain ID', text: 'The chain ID must be a positive whole number.' });
    const request: JobRequest = { url: url.trim(), applicationType, networkFamily };
    if (chainId.trim()) request.chainId = Number(chainId.trim());
    if (list.length) request.contractAddresses = list;
    setProblem(null); setSending(true);
    try { navigate(`/jobs/${(await api.create(request)).id}`); }
    catch (error) { const e = error as ApiError; setProblem({ title: e.code.replaceAll('_', ' '), text: e.message }); setSending(false); }
  }

  return (
    <Shell label="ANALYSIS SETUP" footer="ANALYSIS SETUP · LOCAL PREVIEW">
      <div style={{ paddingTop: 32 }}><Stepper current={1} /></div>
      <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'flex-start', gap: 32, padding: '32px 0 64px' }}>
        <main style={{ flex: '1 1 520px', minWidth: 0 }}>
          <h1>Give Mon something to investigate.</h1>
          <p style={{ fontSize: 20, maxWidth: 560 }}>Paste a dApp URL and send Mon in. No account needed.</p>
          <form noValidate onSubmit={submit} style={{ marginTop: 32 }}>
            <div className="mono sec"><span>01 / TARGET</span></div>
            <label className="field-label" htmlFor="target-url">Target dApp URL</label>
            <input className="url-input" id="target-url" name="url" type="text" inputMode="url" autoComplete="off" spellCheck={false} placeholder="https://example.org" value={url} onChange={(e) => setUrl(e.target.value)} aria-describedby="url-help" />
            <p id="url-help" className="mono muted" style={{ margin: '8px 0 0' }}>HTTP(S) URLs only. Public sites only.</p>

            <div className="mono sec" style={{ marginTop: 40 }}><span>02 / OPTIONAL HINTS</span><span>NOT TREATED AS OBSERVATIONS</span></div>
            <div className="fields">
              <label className="field">Application type
                <select name="applicationType" value={applicationType} onChange={(e) => setApplicationType(e.target.value as 'web3')}><option value="unknown">Not sure</option><option value="web3">Web3 dApp</option><option value="web2">Web2 site</option></select>
              </label>
              <label className="field">Network family
                <select name="networkFamily" value={networkFamily} onChange={(e) => setNetworkFamily(e.target.value as 'evm')}><option value="unknown">Not sure</option><option value="evm">EVM</option><option value="non_evm">Not EVM</option></select>
              </label>
              <label className="field">Chain ID
                <input name="chainId" inputMode="numeric" placeholder="143" value={chainId} onChange={(e) => setChainId(e.target.value)} />
                <small>143 is Monad mainnet. Needed to judge wrong-network handling.</small>
              </label>
            </div>
            <label className="field" style={{ marginTop: 16 }}>Contract addresses
              <textarea name="contractAddresses" rows={2} placeholder="0x…" value={addresses} onChange={(e) => setAddresses(e.target.value)} />
              <small>Up to five. They are shown in the report as supplied by you.</small>
            </label>

            <div className="panel module-included" style={{ marginTop: 24 }}>
              <div className="mono sec"><span>03 / ANALYSIS MODULES</span><span>ALL INCLUDED</span></div>
              <div className="row" aria-label="Included analysis modules">
                <span className="badge lime">Web2 Readiness</span>
                <span className="badge purple">RPC Efficiency</span>
                <span className="badge info">Monad Intelligence</span>
              </div>
              <p className="muted" style={{ margin: '12px 0 0', fontSize: 14 }}>Each investigation runs all three modules. Results depend on the evidence collected; missing checks stay unknown or not evaluated.</p>
            </div>

            <div aria-live="polite">{problem && <div className="msg critical" role="alert"><span className="badge" style={{ background: '#F8F5EC' }}>{problem.title}</span><p>{problem.text}</p></div>}</div>
            <div className="row" style={{ marginTop: 40 }}><button className="btn btn-big" type="submit" disabled={sending}>{sending ? 'Sending…' : 'Release Mon!'}</button></div>
            <div style={{ display: 'flex', alignItems: 'flex-start', gap: 12, marginTop: 20, maxWidth: 560 }}>
              <span className="badge info">NOTE</span>
              <p className="muted" style={{ margin: 0, fontSize: 14 }}>This analysis does not use real funds or execute real transactions. It uses a synthetic wallet.</p>
            </div>
          </form>
        </main>
        <aside className="mon-col" aria-label="Mon" style={{ flex: '0 1 340px', minWidth: 0, width: '100%' }}>
          <div className="panel featured purple mon-card">
            <div className="mon-stage" data-state={sending ? 'exploring' : 'idle'}><img className="mon-figure" src={MON} alt="Mon, the Demonstra mascot, waiting for something to investigate" /></div>
            <div className="mon-say"><span className="mono">MON · {sending ? 'SENDING' : 'IDLE'}</span><p role="status">{sending ? 'On my way…' : url.trim() ? 'Ready when you are.' : 'Waiting for a URL.'}</p></div>
          </div>
        </aside>
      </div>
    </Shell>
  );
}
