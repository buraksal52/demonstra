import { join } from 'node:path';
import { DEMO_ROOT } from './config.ts';

const local = (name: string) => import(new URL(`./${name}.mjs`, import.meta.url).href);
export const PERCEPT_WORKER = join(DEMO_ROOT, 'src', 'perception', 'percept_worker.py');

export async function loadModules() {
  const [agent, policy, lifecycle, wallet, trace, observation, integration, gas, rpc, behaviour] = await Promise.all([
    local('agent/agent'), local('agent/policy'), local('agent/lifecycle-agent'), local('wallet/synthetic-wallet'),
    local('engine/rpc-trace'), local('engine/observation'), local('engine/integration'), local('engine/monad-gas'),
    local('engine/monad-rpc'), local('engine/behaviour'),
  ]);
  return {
    startWorker: agent.startWorker, SENSOR_INIT: agent.SENSOR_INIT,
    LifecycleSafeAgent: lifecycle.LifecycleSafeAgent, makePolicy: policy.makePolicy,
    fakeWalletInitScript: wallet.fakeWalletInitScript, providerConfig: wallet.providerConfig,
    annotateRpcRows: trace.annotateRpcRows, matchRpcPayload: trace.matchRpcPayload,
    reportFromObservation: observation.reportFromObservation,
    analyzeDiscoveredDapp: integration.analyzeDiscoveredDapp,
    analyzeGasHeadroom: gas.analyzeGasHeadroom, gasFinding: gas.gasFinding,
    MonadRpcClient: rpc.MonadRpcClient, behaviourChecks: behaviour.behaviourChecks,
  };
}
export type Modules = Awaited<ReturnType<typeof loadModules>>;
