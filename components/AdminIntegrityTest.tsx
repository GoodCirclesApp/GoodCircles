import React, { useState, useCallback } from 'react';
import {
  FlaskConical, Play, CheckCircle2, XCircle, ChevronDown, ChevronRight,
  AlertTriangle, Clock, Shield, RefreshCw, Terminal, Monitor,
} from 'lucide-react';
import { apiClient } from '../services/apiClient';

// ── Types ─────────────────────────────────────────────────────────────────────

interface StepResult {
  step: string; method: string; path: string;
  expectedStatus: number; actualStatus: number;
  durationMs: number; passed: boolean;
  errorMessage?: string; responseSnippet?: string;
}

interface WorkflowResult {
  id: string; suite: string; name: string;
  role: string; userEmail: string; passed: boolean;
  steps: StepResult[]; failedStep?: string;
  errorSummary?: string; totalDurationMs: number;
}

interface FrontendStep {
  name: string; passed: boolean; durationMs: number; errors: string[];
}

interface FrontendSuiteResult {
  suite: string; role: string; userEmail: string;
  passed: boolean; steps: FrontendStep[]; totalDurationMs: number;
}

interface TestRunReport {
  ranAt: string; durationMs: number;
  totalWorkflows: number; passed: number; failed: number;
  rolesCovered: string[];
  workflows: WorkflowResult[];
  setupErrors: string[];
  frontend: {
    suites: FrontendSuiteResult[];
    totalSteps: number; passed: number; failed: number;
    setupError?: string;
  };
}

// ── Helpers ───────────────────────────────────────────────────────────────────

const SUITE_COLORS: Record<string, string> = {
  Public:         'bg-slate-100  text-slate-700  border-slate-300',
  Neighbor:       'bg-emerald-50 text-emerald-700 border-emerald-300',
  Merchant:       'bg-purple-50  text-purple-700  border-purple-300',
  Nonprofit:      'bg-rose-50    text-rose-700    border-rose-300',
  'Platform Admin':'bg-indigo-50 text-indigo-700  border-indigo-300',
  'Admin Portal': 'bg-indigo-50  text-indigo-700  border-indigo-300',
};

const suiteColor = (suite: string) =>
  SUITE_COLORS[suite] ?? 'bg-gray-50 text-gray-700 border-gray-300';

function fmtMs(ms: number) {
  return ms >= 1000 ? `${(ms / 1000).toFixed(1)}s` : `${ms}ms`;
}

function groupBySuite<T extends { suite: string }>(items: T[]): Record<string, T[]> {
  const map: Record<string, T[]> = {};
  for (const w of items) (map[w.suite] ??= []).push(w);
  return map;
}

// ── API test sub-components ───────────────────────────────────────────────────

function ApiStepRow({ step }: { step: StepResult }) {
  const [open, setOpen] = useState(false);
  return (
    <div className={`text-xs border rounded px-3 py-2 mb-1 ${step.passed ? 'border-green-200 bg-green-50' : 'border-red-200 bg-red-50'}`}>
      <div className="flex items-center justify-between cursor-pointer" onClick={() => !step.passed && setOpen(o => !o)}>
        <div className="flex items-center gap-2">
          {step.passed ? <CheckCircle2 className="w-3.5 h-3.5 text-green-500 shrink-0" /> : <XCircle className="w-3.5 h-3.5 text-red-500 shrink-0" />}
          <span className="font-mono text-[11px]">{step.step}</span>
        </div>
        <div className="flex items-center gap-3 shrink-0">
          <span className="text-gray-400">{fmtMs(step.durationMs)}</span>
          {!step.passed && <span className={`font-bold ${step.actualStatus >= 500 ? 'text-red-600' : 'text-orange-500'}`}>{step.actualStatus || 'ERR'}</span>}
          {!step.passed && (open ? <ChevronDown className="w-3 h-3 text-gray-400" /> : <ChevronRight className="w-3 h-3 text-gray-400" />)}
        </div>
      </div>
      {!step.passed && open && (
        <div className="mt-2 space-y-1 pl-5">
          {step.errorMessage && <p className="text-red-700 font-medium">{step.errorMessage}</p>}
          {step.responseSnippet && (
            <pre className="text-[10px] bg-red-100 text-red-800 rounded p-2 overflow-x-auto whitespace-pre-wrap break-words">{step.responseSnippet}</pre>
          )}
          <p className="text-gray-500">Expected {step.expectedStatus} → got {step.actualStatus || 'no response'}</p>
        </div>
      )}
    </div>
  );
}

function ApiWorkflowCard({ w }: { w: WorkflowResult }) {
  const [open, setOpen] = useState(!w.passed);
  return (
    <div className={`border rounded-lg mb-2 overflow-hidden ${w.passed ? 'border-green-200' : 'border-red-300'}`}>
      <div className={`flex items-center justify-between px-4 py-3 cursor-pointer ${w.passed ? 'bg-green-50 hover:bg-green-100' : 'bg-red-50 hover:bg-red-100'}`} onClick={() => setOpen(o => !o)}>
        <div className="flex items-center gap-3 min-w-0">
          {w.passed ? <CheckCircle2 className="w-4 h-4 text-green-500 shrink-0" /> : <XCircle className="w-4 h-4 text-red-500 shrink-0" />}
          <div className="min-w-0">
            <span className="font-medium text-sm text-gray-800">{w.name}</span>
            {!w.passed && w.errorSummary && <p className="text-xs text-red-600 truncate">{w.errorSummary}</p>}
          </div>
        </div>
        <div className="flex items-center gap-3 shrink-0 ml-2">
          <span className="text-xs text-gray-400">{fmtMs(w.totalDurationMs)}</span>
          <span className="text-xs text-gray-500 hidden sm:block">{w.userEmail}</span>
          {open ? <ChevronDown className="w-4 h-4 text-gray-400" /> : <ChevronRight className="w-4 h-4 text-gray-400" />}
        </div>
      </div>
      {open && (
        <div className="px-4 py-3 border-t border-gray-100 bg-white">
          {w.steps.map((s, i) => <ApiStepRow key={i} step={s} />)}
        </div>
      )}
    </div>
  );
}

function ApiSuiteSection({ suite, workflows }: { suite: string; workflows: WorkflowResult[] }) {
  const passed = workflows.filter(w => w.passed).length;
  const failed = workflows.length - passed;
  return (
    <div className="mb-6">
      <div className={`flex items-center gap-3 px-4 py-2 rounded-lg border mb-3 ${suiteColor(suite)}`}>
        <span className="font-bold text-sm">{suite}</span>
        <span className="ml-auto text-xs font-medium">{passed} passed · {failed} failed · {workflows.length} workflows</span>
      </div>
      {workflows.map(w => <ApiWorkflowCard key={w.id} w={w} />)}
    </div>
  );
}

// ── Frontend test sub-components ──────────────────────────────────────────────

function FeStepRow({ step }: { step: FrontendStep }) {
  const [open, setOpen] = useState(false);
  return (
    <div className={`text-xs border rounded px-3 py-2 mb-1 ${step.passed ? 'border-green-200 bg-green-50' : 'border-red-200 bg-red-50'}`}>
      <div className="flex items-center justify-between cursor-pointer" onClick={() => !step.passed && setOpen(o => !o)}>
        <div className="flex items-center gap-2">
          {step.passed ? <CheckCircle2 className="w-3.5 h-3.5 text-green-500 shrink-0" /> : <XCircle className="w-3.5 h-3.5 text-red-500 shrink-0" />}
          <span className="text-[11px]">{step.name}</span>
        </div>
        <div className="flex items-center gap-3 shrink-0">
          <span className="text-gray-400">{fmtMs(step.durationMs)}</span>
          {!step.passed && <span className="font-bold text-red-500">{step.errors.length} error{step.errors.length !== 1 ? 's' : ''}</span>}
          {!step.passed && (open ? <ChevronDown className="w-3 h-3 text-gray-400" /> : <ChevronRight className="w-3 h-3 text-gray-400" />)}
        </div>
      </div>
      {!step.passed && open && (
        <div className="mt-2 pl-5 space-y-1">
          {step.errors.map((e, i) => (
            <pre key={i} className="text-[10px] bg-red-100 text-red-800 rounded p-2 overflow-x-auto whitespace-pre-wrap break-words">{e}</pre>
          ))}
        </div>
      )}
    </div>
  );
}

function FeSuiteCard({ suite }: { suite: FrontendSuiteResult }) {
  const [open, setOpen] = useState(!suite.passed);
  const failed = suite.steps.filter(s => !s.passed).length;
  return (
    <div className={`border rounded-lg mb-2 overflow-hidden ${suite.passed ? 'border-green-200' : 'border-red-300'}`}>
      <div className={`flex items-center justify-between px-4 py-3 cursor-pointer ${suite.passed ? 'bg-green-50 hover:bg-green-100' : 'bg-red-50 hover:bg-red-100'}`} onClick={() => setOpen(o => !o)}>
        <div className="flex items-center gap-3">
          {suite.passed ? <CheckCircle2 className="w-4 h-4 text-green-500 shrink-0" /> : <XCircle className="w-4 h-4 text-red-500 shrink-0" />}
          <div>
            <span className="font-medium text-sm text-gray-800">{suite.suite}</span>
            {!suite.passed && <p className="text-xs text-red-600">{failed} view{failed !== 1 ? 's' : ''} had console errors or crashes</p>}
          </div>
        </div>
        <div className="flex items-center gap-3 shrink-0 ml-2">
          <span className="text-xs text-gray-400">{fmtMs(suite.totalDurationMs)}</span>
          <span className="text-xs text-gray-500 hidden sm:block">{suite.userEmail}</span>
          {open ? <ChevronDown className="w-4 h-4 text-gray-400" /> : <ChevronRight className="w-4 h-4 text-gray-400" />}
        </div>
      </div>
      {open && (
        <div className="px-4 py-3 border-t border-gray-100 bg-white">
          {suite.steps.map((s, i) => <FeStepRow key={i} step={s} />)}
        </div>
      )}
    </div>
  );
}

// ── Main component ────────────────────────────────────────────────────────────

export default function AdminIntegrityTest() {
  const [running, setRunning] = useState(false);
  const [report, setReport] = useState<TestRunReport | null>(null);
  const [error, setError] = useState<string | null>(null);

  const runTests = useCallback(async () => {
    setRunning(true);
    setError(null);
    setReport(null);
    try {
      /**
       * Through apiClient, not a raw fetch with a token read out of
       * localStorage.
       *
       * Access tokens last fifteen minutes. This screen read one directly and
       * sent it with no refresh, so an admin who had the portal open for a
       * quarter of an hour -- which is entirely normal while reading a report --
       * pressed Run and got "Server returned 403: Invalid or expired token",
       * while every other screen carried on working because apiClient had
       * quietly refreshed behind them. The run had not failed; the request had
       * never been authorised.
       *
       * apiClient attaches the current token, retries once after refreshing on
       * a 401 or 403, and throws with the server's own message.
       */
      setReport(await apiClient.post<TestRunReport>('/admin/test/run', {}));
    } catch (err: any) {
      setError(err.message ?? 'Unknown error');
    } finally {
      setRunning(false);
    }
  }, []);

  const apiSuites = report ? groupBySuite(report.workflows) : {};
  const fe = report?.frontend;

  const totalFailed = (report?.failed ?? 0) + (fe?.failed ?? 0);

  return (
    <div className="max-w-4xl mx-auto p-6 space-y-6">
      {/* Header */}
      <div className="flex items-center gap-3">
        <FlaskConical className="w-6 h-6 text-indigo-600" />
        <div>
          <h2 className="text-xl font-bold text-gray-900">System Integrity Test</h2>
          <p className="text-sm text-gray-500">API + headless browser — tests every endpoint and every rendered view across all roles</p>
        </div>
      </div>

      <button
        onClick={runTests}
        disabled={running}
        className="flex items-center gap-2 px-6 py-3 bg-indigo-600 hover:bg-indigo-700 disabled:opacity-60 text-white font-semibold rounded-xl transition-colors"
      >
        {running
          ? <><RefreshCw className="w-4 h-4 animate-spin" /> Running full suite…</>
          : <><Play className="w-4 h-4" /> Run System Tests</>}
      </button>

      {running && (
        <div className="text-sm text-gray-500 animate-pulse space-y-1">
          <p>Phase 1: Testing all API workflows across all roles…</p>
          <p>Phase 2: Launching headless browser, navigating every view as each role…</p>
          <p className="text-xs text-gray-400">This takes 60–120 seconds total.</p>
        </div>
      )}

      {error && (
        <div className="flex items-start gap-3 bg-red-50 border border-red-200 rounded-xl p-4">
          <AlertTriangle className="w-5 h-5 text-red-500 shrink-0 mt-0.5" />
          <div>
            <p className="font-semibold text-red-700">Test run failed to start</p>
            <p className="text-sm text-red-600 mt-1">{error}</p>
          </div>
        </div>
      )}

      {report && (
        <div className="space-y-8">
          {/* Combined summary */}
          <div className="grid grid-cols-2 sm:grid-cols-5 gap-3">
            <div className="bg-white border border-gray-200 rounded-xl p-4 text-center">
              <p className="text-2xl font-bold text-gray-900">{report.totalWorkflows}</p>
              <p className="text-xs text-gray-500 mt-1 uppercase tracking-wide">API Workflows</p>
            </div>
            <div className="bg-white border border-gray-200 rounded-xl p-4 text-center">
              <p className="text-2xl font-bold text-gray-900">{fe?.totalSteps ?? 0}</p>
              <p className="text-xs text-gray-500 mt-1 uppercase tracking-wide">UI Steps</p>
            </div>
            <div className="bg-green-50 border border-green-200 rounded-xl p-4 text-center">
              <p className="text-2xl font-bold text-green-700">{report.passed + (fe?.passed ?? 0)}</p>
              <p className="text-xs text-green-600 mt-1 uppercase tracking-wide">Passed</p>
            </div>
            <div className={`border rounded-xl p-4 text-center ${totalFailed > 0 ? 'bg-red-50 border-red-200' : 'bg-gray-50 border-gray-200'}`}>
              <p className={`text-2xl font-bold ${totalFailed > 0 ? 'text-red-700' : 'text-gray-400'}`}>{totalFailed}</p>
              <p className={`text-xs mt-1 uppercase tracking-wide ${totalFailed > 0 ? 'text-red-600' : 'text-gray-400'}`}>Failed</p>
            </div>
            <div className="bg-white border border-gray-200 rounded-xl p-4 text-center">
              <p className="text-2xl font-bold text-gray-700">{fmtMs(report.durationMs)}</p>
              <p className="text-xs text-gray-500 mt-1 uppercase tracking-wide">Duration</p>
            </div>
          </div>

          {/* Meta */}
          <div className="flex flex-wrap gap-4 text-xs text-gray-500">
            <span className="flex items-center gap-1"><Clock className="w-3.5 h-3.5" />{new Date(report.ranAt).toLocaleString()}</span>
            <span className="flex items-center gap-1"><Shield className="w-3.5 h-3.5" />Roles covered: {report.rolesCovered.join(', ')}</span>
          </div>

          {/* Setup warnings */}
          {report.setupErrors.length > 0 && (
            <div className="bg-amber-50 border border-amber-200 rounded-xl p-4">
              <div className="flex items-center gap-2 mb-2">
                <AlertTriangle className="w-4 h-4 text-amber-500" />
                <span className="font-semibold text-amber-700 text-sm">DB setup notes</span>
              </div>
              <ul className="space-y-1">
                {report.setupErrors.map((e, i) => <li key={i} className="text-xs text-amber-700">• {e}</li>)}
              </ul>
            </div>
          )}

          {/* Frontend setup error */}
          {fe?.setupError && (
            <div className="bg-amber-50 border border-amber-200 rounded-xl p-4">
              <div className="flex items-center gap-2"><AlertTriangle className="w-4 h-4 text-amber-500" />
                <span className="font-semibold text-amber-700 text-sm">Browser test unavailable: {fe.setupError}</span>
              </div>
            </div>
          )}

          {/* Failing summary */}
          {totalFailed > 0 && (
            <div className="bg-red-50 border border-red-200 rounded-xl p-4">
              <div className="flex items-center gap-2 mb-3">
                <Terminal className="w-4 h-4 text-red-500" />
                <span className="font-semibold text-red-700 text-sm">{totalFailed} failures — expand cards below for full error details</span>
              </div>
              <ul className="space-y-2">
                {report.workflows.filter(w => !w.passed).map(w => (
                  <li key={w.id} className="text-xs">
                    <span className="font-medium text-red-800">[API · {w.suite}] {w.name}</span>
                    {w.failedStep && <span className="text-red-600"> → <code className="font-mono">{w.failedStep}</code></span>}
                    {w.errorSummary && <p className="text-red-600 mt-0.5 pl-2 italic">{w.errorSummary}</p>}
                  </li>
                ))}
                {fe?.suites.flatMap(s => s.steps.filter(st => !st.passed).map(st => (
                  <li key={`${s.suite}-${st.name}`} className="text-xs">
                    <span className="font-medium text-red-800">[UI · {s.suite}] {st.name}</span>
                    {st.errors[0] && <p className="text-red-600 mt-0.5 pl-2 italic truncate">{st.errors[0]}</p>}
                  </li>
                )))}
              </ul>
            </div>
          )}

          {/* ── API Results ── */}
          <div>
            <h3 className="text-sm font-semibold text-gray-700 mb-4 uppercase tracking-wide flex items-center gap-2">
              <Terminal className="w-4 h-4" /> API Workflow Results
            </h3>
            {Object.entries(apiSuites).map(([suite, workflows]) => (
              <ApiSuiteSection key={suite} suite={suite} workflows={workflows} />
            ))}
          </div>

          {/* ── Frontend Results ── */}
          {fe && fe.suites.length > 0 && (
            <div>
              <h3 className="text-sm font-semibold text-gray-700 mb-4 uppercase tracking-wide flex items-center gap-2">
                <Monitor className="w-4 h-4" /> Browser / UI Rendering Results
                <span className="text-xs font-normal text-gray-400 normal-case">Headless Chromium · navigates every view as each role</span>
              </h3>
              {fe.suites.map(s => <FeSuiteCard key={s.suite} suite={s} />)}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
