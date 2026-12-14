import React, { useCallback, useEffect, useState } from 'react';
import { Clock, DollarSign, Lock } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { useToast } from '../components/ui/Toast';
import { Modal } from '../components/ui/Modal';
import { formatDateTime, formatMoney } from '../utils/formatters';
import type { CashierShift, NextShiftFloatInfo } from '../types/hims';

export function ShiftsView() {
  const { activeTenant, activeBranchId, branches, dbUser, nextShiftFloats, hasPermission, apiFetch, refreshSession } =
    useAuth();
  const { showToast } = useToast();

  const [registers, setRegisters] = useState<CashierShift[]>([]);
  const [branchFloats, setBranchFloats] = useState<Record<string, NextShiftFloatInfo>>({});
  const [loading, setLoading] = useState(true);
  const [openingFloat, setOpeningFloat] = useState('5000.00');
  const [submitting, setSubmitting] = useState(false);

  const [closingRegister, setClosingRegister] = useState<CashierShift | null>(null);
  const [countedCash, setCountedCash] = useState('');
  const [cashSubmitted, setCashSubmitted] = useState('0.00');
  const [submittedTo, setSubmittedTo] = useState('');
  const [varianceNotes, setVarianceNotes] = useState('');

  const [paidOutRegister, setPaidOutRegister] = useState<CashierShift | null>(null);
  const [paidOutAmount, setPaidOutAmount] = useState('');
  const [paidOutReason, setPaidOutReason] = useState('');
  const [paidOutHistory, setPaidOutHistory] = useState<Record<string, Array<{ id: string; amount: string; reason: string; createdAt: string; recordedBy: string | null; recordedByName: string | null }>>>({});

  const loadRegisters = useCallback(async () => {
    setLoading(true);
    try {
      const res = await apiFetch<{
        data: CashierShift[];
        nextShiftFloats?: Record<string, NextShiftFloatInfo>;
      }>('/shifts');
      setRegisters(res.data);
      const historyEntries = await Promise.all(res.data.map(async (shift) => {
        try {
          const history = await apiFetch<{ data: Array<{ id: string; amount: string; reason: string; createdAt: string; recordedBy: string | null; recordedByName: string | null }> }>(`/shifts/${shift.id}/paid-outs`);
          return [shift.id, history.data] as const;
        } catch {
          return [shift.id, []] as const;
        }
      }));
      setPaidOutHistory(Object.fromEntries(historyEntries));
      if (res.nextShiftFloats) {
        setBranchFloats(res.nextShiftFloats);
      }
    } catch (err: unknown) {
      showToast((err as Error)?.message || 'Failed to load registers.', 'error');
    } finally {
      setLoading(false);
    }
  }, [apiFetch, showToast]);

  useEffect(() => {
    loadRegisters();
  }, [loadRegisters]);

  const currency = activeTenant?.currency || 'KES';
  const tz = activeTenant?.timezone || 'Africa/Nairobi';
  const hasMultipleBranches = branches.length > 1;
  const activeBranch = branches.find((b) => b.id === activeBranchId);
  const canManageRegister = hasPermission('shifts:manage');
  const openRegisterForBranch = registers.find(
    (s) => s.branchId === activeBranchId && s.status === 'open'
  );
  const isAssignedToCurrentUser = Boolean(
    openRegisterForBranch && dbUser && openRegisterForBranch.cashierUserId === dbUser.id
  );
  const openByOtherUser = Boolean(openRegisterForBranch && !isAssignedToCurrentUser);
  const holderName =
    openRegisterForBranch?.cashierName || openRegisterForBranch?.cashierEmail || 'another user';

  const nextFloatInfo = branchFloats[activeBranchId] || nextShiftFloats[activeBranchId];
  const hasPreviousRegister = Boolean(nextFloatInfo?.hasPreviousShift);

  const countedNum = Number(countedCash);
  const submittedNum = cashSubmitted === '' ? 0 : Number(cashSubmitted);
  const isCloseAmountsValid =
    countedCash !== '' &&
    Number.isFinite(countedNum) &&
    countedNum >= 0 &&
    Number.isFinite(submittedNum) &&
    submittedNum >= 0 &&
    submittedNum <= countedNum;
  const nextDayDrawerBalance = isCloseAmountsValid ? Math.max(0, countedNum - submittedNum) : null;
  const closeVariance =
    closingRegister && countedCash !== '' && Number.isFinite(countedNum)
      ? countedNum - Math.max(0, Number(closingRegister.expectedCash || 0))
      : null;

  const availablePaidOutCash = paidOutRegister
    ? Math.max(0, Number(paidOutRegister.expectedCash || 0))
    : 0;
  const paidOutNum = Number(paidOutAmount);
  const isPaidOutAmountValid =
    paidOutAmount !== '' &&
    Number.isFinite(paidOutNum) &&
    paidOutNum > 0 &&
    paidOutNum <= availablePaidOutCash + 0.0001;

  const handleOpenRegister = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canManageRegister) return;
    setSubmitting(true);
    try {
      await apiFetch('/shifts/open', {
        method: 'POST',
        body: JSON.stringify(
          hasPreviousRegister
            ? { branchId: activeBranchId }
            : { branchId: activeBranchId, openingFloat }
        ),
      });
      showToast('Cash register opened and assigned to you.');
      await Promise.all([loadRegisters(), refreshSession()]);
    } catch (err: unknown) {
      showToast((err as Error)?.message || 'Failed to open register.', 'error');
    } finally {
      setSubmitting(false);
    }
  };

  const handleCloseRegister = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!closingRegister || !isCloseAmountsValid) return;
    setSubmitting(true);
    try {
      await apiFetch(`/shifts/${closingRegister.id}/close`, {
        method: 'POST',
        body: JSON.stringify({
          countedCash,
          cashSubmitted: cashSubmitted === '' ? '0.00' : cashSubmitted,
          submittedTo: submittedTo.trim() || null,
          varianceNotes,
        }),
      });
      showToast('Register closed. Remaining drawer balance carried over to next register.');
      setClosingRegister(null);
      setCountedCash('');
      setCashSubmitted('0.00');
      setSubmittedTo('');
      setVarianceNotes('');
      await Promise.all([loadRegisters(), refreshSession()]);
    } catch (err: unknown) {
      showToast((err as Error)?.message || 'Failed to close register.', 'error');
    } finally {
      setSubmitting(false);
    }
  };

  const handlePaidOut = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!paidOutRegister || !isPaidOutAmountValid) return;
    setSubmitting(true);
    try {
      await apiFetch(`/shifts/${paidOutRegister.id}/paid-out`, {
        method: 'POST',
        body: JSON.stringify({ amount: paidOutAmount, reason: paidOutReason }),
      });
      showToast('Drawer paid-out recorded.');
      setPaidOutRegister(null);
      setPaidOutAmount('');
      setPaidOutReason('');
      await Promise.all([loadRegisters(), refreshSession()]);
    } catch (err: unknown) {
      showToast((err as Error)?.message || 'Failed to record paid-out.', 'error');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="space-y-6">
      {/* Active Branch Register Panel */}
      <div className="bg-white border border-slate-200 rounded-xl p-6">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <h2 className="font-display font-semibold text-base text-slate-900">
              {hasMultipleBranches
                ? `Active Branch Cash Register — ${activeBranch?.name} (${activeBranch?.code})`
                : `Cash Register Drawer — ${activeTenant?.name || activeBranch?.name}`}
            </h2>
            <p className="text-xs text-slate-500 mt-1">
              Track opening float, cash sales, cash submissions to authority, and automatic next-day drawer balance carry-over.
            </p>
          </div>

          {!openRegisterForBranch && canManageRegister && (
            <form onSubmit={handleOpenRegister} className="flex flex-wrap items-center gap-3">
              {hasPreviousRegister && nextFloatInfo ? (
                <div className="flex items-center gap-2.5 bg-slate-50 border border-slate-200 rounded-lg px-3.5 py-2">
                  <Lock className="w-3.5 h-3.5 text-teal-700 shrink-0" />
                  <div>
                    <div className="text-[11px] font-medium text-slate-600">
                      Next Register Drawer Balance (Auto Carry-Over)
                    </div>
                    <div className="font-mono text-xs font-bold text-slate-900">
                      {formatMoney(nextFloatInfo.openingFloat, currency)}
                      <span className="ml-2 font-sans font-normal text-[11px] text-slate-500">
                        (Counted {formatMoney(nextFloatInfo.lastCountedCash || '0', currency)} − Submitted{' '}
                        {formatMoney(nextFloatInfo.lastCashSubmitted || '0', currency)})
                      </span>
                    </div>
                  </div>
                </div>
              ) : (
                <div className="flex items-center gap-2">
                  <label className="text-xs font-medium text-slate-600">Initial Float:</label>
                  <input
                    type="number"
                    step="0.01"
                    min="0"
                    value={openingFloat}
                    onChange={(e) => setOpeningFloat(e.target.value)}
                    placeholder="Initial Float"
                    className="w-36 bg-slate-50 border border-slate-300 rounded-lg px-3 py-2 text-xs font-mono"
                  />
                </div>
              )}
              <button
                type="submit"
                disabled={submitting}
                className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-white bg-teal-700 hover:bg-teal-800 rounded-lg"
              >
                <Clock className="w-3.5 h-3.5" />
                Open Register
              </button>
            </form>
          )}

          {!openRegisterForBranch && !canManageRegister && (
            <div className="inline-flex items-center gap-2 px-3 py-2 rounded-lg bg-slate-50 border border-slate-200 text-xs text-slate-600">
              <Lock className="w-3.5 h-3.5 text-slate-500" />
              Only a cashier or user with Register Access permission can open the register.
            </div>
          )}
        </div>

        {openRegisterForBranch && (
          <div className="mt-5 pt-5 border-t border-slate-200 space-y-5">
            {openByOtherUser ? (
              <div className="p-4 bg-amber-50 border border-amber-200 rounded-lg flex flex-wrap items-start justify-between gap-3">
                <div className="flex items-start gap-2.5">
                  <Lock className="w-4 h-4 text-amber-700 mt-0.5 shrink-0" />
                  <div className="text-xs space-y-1">
                    <div className="font-semibold text-amber-950">
                      Register Currently Open &amp; Assigned to {holderName}
                    </div>
                    <p className="text-amber-800">
                      Opened {formatDateTime(openRegisterForBranch.openedAt, tz)}. Once opened, another user cannot open or close this register until {holderName} closes it.
                    </p>
                  </div>
                </div>
                <span className="px-2.5 py-1 rounded bg-amber-100 text-amber-900 text-[11px] font-semibold">
                  Locked to {holderName}
                </span>
              </div>
            ) : (
              <div className="flex items-center justify-between text-xs">
                <span className="text-slate-500">
                  Assigned User:{' '}
                  <span className="font-semibold text-slate-900">
                    {openRegisterForBranch.cashierName || openRegisterForBranch.cashierEmail}
                  </span>
                </span>
                <span className="text-emerald-700 font-medium">
                  Open since {formatDateTime(openRegisterForBranch.openedAt, tz)}
                </span>
              </div>
            )}

            <div className="grid grid-cols-2 sm:grid-cols-5 gap-4">
              <div>
                <div className="text-xs text-slate-500">Opening Float</div>
                <div className="mt-1 font-mono text-sm font-semibold text-slate-900">
                  {formatMoney(openRegisterForBranch.openingFloat, currency)}
                </div>
              </div>
              <div>
                <div className="text-xs text-slate-500">Cash Sales</div>
                <div className="mt-1 font-mono text-sm font-semibold text-emerald-700">
                  +{formatMoney(openRegisterForBranch.cashSalesTotal, currency)}
                </div>
              </div>
              <div>
                <div className="text-xs text-slate-500">Cash Refunds</div>
                <div className="mt-1 font-mono text-sm font-semibold text-red-700">
                  -{formatMoney(openRegisterForBranch.cashRefundsTotal, currency)}
                </div>
              </div>
              <div>
                <div className="text-xs text-slate-500">Paid-Outs</div>
                <div className="mt-1 font-mono text-sm font-semibold text-amber-700">
                  -{formatMoney(openRegisterForBranch.paidOutsTotal, currency)}
                </div>
              </div>
              <div>
                <div className="text-xs text-slate-500">Expected Drawer Cash</div>
                <div className="mt-1 font-mono text-base font-bold text-slate-900">
                  {formatMoney(openRegisterForBranch.expectedCash, currency)}
                </div>
              </div>
            </div>

            <div className="p-4 bg-slate-50 border border-slate-200 rounded-lg">
              <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
                <span className="text-xs font-semibold text-slate-800">
                  Sales Paid via Other Payment Forms (Non-Drawer)
                </span>
                <span className="text-xs text-slate-600">
                  Total All-Method Sales:{' '}
                  <span className="font-mono font-bold text-slate-900">
                    {formatMoney(
                      openRegisterForBranch.totalSalesAmount ?? openRegisterForBranch.cashSalesTotal,
                      currency
                    )}
                  </span>
                </span>
              </div>
              <div className="grid grid-cols-2 sm:grid-cols-5 gap-4">
                <div>
                  <div className="text-[11px] text-slate-500">M-Pesa</div>
                  <div className="mt-0.5 font-mono text-sm font-semibold text-emerald-700">
                    {formatMoney(openRegisterForBranch.mpesaSalesTotal ?? '0', currency)}
                  </div>
                </div>
                <div>
                  <div className="text-[11px] text-slate-500">Card</div>
                  <div className="mt-0.5 font-mono text-sm font-semibold text-slate-900">
                    {formatMoney(openRegisterForBranch.cardSalesTotal ?? '0', currency)}
                  </div>
                </div>
                <div>
                  <div className="text-[11px] text-slate-500">Bank Transfer</div>
                  <div className="mt-0.5 font-mono text-sm font-semibold text-slate-900">
                    {formatMoney(openRegisterForBranch.bankTransferSalesTotal ?? '0', currency)}
                  </div>
                </div>
                <div>
                  <div className="text-[11px] text-slate-500">Credit Sales</div>
                  <div className="mt-0.5 font-mono text-sm font-semibold text-amber-700">
                    {formatMoney(openRegisterForBranch.creditSalesTotal ?? '0', currency)}
                  </div>
                </div>
                <div>
                  <div className="text-[11px] text-slate-500">Total Other Payments</div>
                  <div className="mt-0.5 font-mono text-sm font-bold text-teal-800">
                    {formatMoney(openRegisterForBranch.otherPaymentsTotal ?? '0', currency)}
                  </div>
                </div>
              </div>
            </div>

            <div className="rounded-lg border border-slate-200 overflow-hidden">
              <div className="px-4 py-3 bg-slate-50 border-b border-slate-200 flex items-center justify-between">
                <span className="text-xs font-semibold text-slate-800">Paid-Out Transaction History</span>
                <span className="text-[11px] text-slate-500">{(paidOutHistory[openRegisterForBranch.id] || []).length} records</span>
              </div>
              {(paidOutHistory[openRegisterForBranch.id] || []).length === 0 ? (
                <p className="px-4 py-4 text-xs text-slate-500">No paid-outs have been recorded for this shift.</p>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-xs">
                    <thead className="bg-white text-slate-500">
                      <tr>
                        <th className="px-4 py-2 font-medium">Date / Time</th>
                        <th className="px-4 py-2 font-medium">Reason</th>
                        <th className="px-4 py-2 font-medium">Recorded By</th>
                        <th className="px-4 py-2 font-medium text-right">Amount</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {(paidOutHistory[openRegisterForBranch.id] || []).map((item) => (
                        <tr key={item.id}>
                          <td className="px-4 py-2 whitespace-nowrap text-slate-600">{formatDateTime(item.createdAt, tz)}</td>
                          <td className="px-4 py-2 text-slate-800">{item.reason || '—'}</td>
                          <td className="px-4 py-2 text-slate-600">{item.recordedByName || item.recordedBy || 'Unknown'}</td>
                          <td className="px-4 py-2 text-right font-mono font-semibold text-amber-700">-{formatMoney(item.amount, currency)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>

            {isAssignedToCurrentUser && canManageRegister && (
              <div className="flex flex-wrap items-center gap-3">
                <button
                  type="button"
                  onClick={() => {
                    setPaidOutRegister(openRegisterForBranch);
                    setPaidOutAmount('');
                    setPaidOutReason('');
                  }}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50"
                >
                  <DollarSign className="w-3.5 h-3.5" />
                  Record Paid-Out
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setClosingRegister(openRegisterForBranch);
                    setCountedCash(openRegisterForBranch.expectedCash);
                    setCashSubmitted('0.00');
                    setSubmittedTo('');
                    setVarianceNotes('');
                  }}
                  className="px-4 py-2 text-xs font-semibold text-white bg-slate-900 hover:bg-slate-800 rounded-lg"
                >
                  Close Register &amp; Submit Cash
                </button>
              </div>
            )}
          </div>
        )}
      </div>

      {/* Register History */}
      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-200">
          <h3 className="font-display font-semibold text-sm text-slate-900">Register Cash Control History</h3>
        </div>
        {loading ? (
          <div className="p-8 text-center text-sm text-slate-500">Loading registers...</div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs border-collapse">
              <thead>
                <tr className="bg-slate-50 border-b border-slate-200 text-slate-500">
                  <th className="px-4 py-3 font-medium">Opened</th>
                  <th className="px-4 py-3 font-medium">
                    {hasMultipleBranches ? 'Branch / Assigned User' : 'Assigned User'}
                  </th>
                  <th className="px-4 py-3 font-medium text-right">Float</th>
                  <th className="px-4 py-3 font-medium text-right">Cash Sales</th>
                  <th className="px-4 py-3 font-medium text-right">Other Payments</th>
                  <th className="px-4 py-3 font-medium text-right">Total Sales</th>
                  <th className="px-4 py-3 font-medium text-right">Expected</th>
                  <th className="px-4 py-3 font-medium text-right">Counted</th>
                  <th className="px-4 py-3 font-medium text-right">Submitted</th>
                  <th className="px-4 py-3 font-medium text-right">Drawer Balance</th>
                  <th className="px-4 py-3 font-medium text-right">Variance</th>
                  <th className="px-4 py-3 font-medium">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {registers.map((s) => {
                  const otherParts: string[] = [];
                  if (Number(s.mpesaSalesTotal || 0) > 0) {
                    otherParts.push(`M-Pesa ${formatMoney(s.mpesaSalesTotal!, currency)}`);
                  }
                  if (Number(s.cardSalesTotal || 0) > 0) {
                    otherParts.push(`Card ${formatMoney(s.cardSalesTotal!, currency)}`);
                  }
                  if (Number(s.bankTransferSalesTotal || 0) > 0) {
                    otherParts.push(`Bank ${formatMoney(s.bankTransferSalesTotal!, currency)}`);
                  }
                  if (Number(s.creditSalesTotal || 0) > 0) {
                    otherParts.push(`Credit ${formatMoney(s.creditSalesTotal!, currency)}`);
                  }

                  return (
                  <tr key={s.id} className="hover:bg-slate-50">
                    <td className="px-4 py-3 font-mono text-slate-600 whitespace-nowrap">
                      {formatDateTime(s.openedAt, tz)}
                    </td>
                    <td className="px-4 py-3">
                      {hasMultipleBranches && (
                        <div className="font-medium text-slate-900">{s.branchCode} — {s.branchName}</div>
                      )}
                      <div className={hasMultipleBranches ? 'text-slate-500' : 'font-medium text-slate-900'}>
                        {s.cashierName || s.cashierEmail}
                      </div>
                    </td>
                    <td className="px-4 py-3 text-right font-mono">{formatMoney(s.openingFloat, currency)}</td>
                    <td className="px-4 py-3 text-right font-mono">{formatMoney(s.cashSalesTotal, currency)}</td>
                    <td className="px-4 py-3 text-right font-mono">
                      <div className="font-medium text-slate-900">
                        {formatMoney(s.otherPaymentsTotal ?? '0', currency)}
                      </div>
                      {otherParts.length > 0 && (
                        <div className="font-sans text-[10px] text-slate-500 whitespace-nowrap">
                          {otherParts.join(' · ')}
                        </div>
                      )}
                    </td>
                    <td className="px-4 py-3 text-right font-mono font-semibold text-slate-900">
                      {formatMoney(s.totalSalesAmount ?? s.cashSalesTotal, currency)}
                    </td>
                    <td className="px-4 py-3 text-right font-mono font-semibold">
                      {formatMoney(s.expectedCash, currency)}
                    </td>
                    <td className="px-4 py-3 text-right font-mono">
                      {s.countedCash !== null ? formatMoney(s.countedCash, currency) : '-'}
                    </td>
                    <td className="px-4 py-3 text-right font-mono">
                      {s.cashSubmitted !== null && s.cashSubmitted !== undefined ? (
                        <div>
                          <div className="text-slate-900">{formatMoney(s.cashSubmitted, currency)}</div>
                          {s.submittedTo && (
                            <div className="font-sans text-[10px] text-slate-500 truncate max-w-[120px] ml-auto">
                              to {s.submittedTo}
                            </div>
                          )}
                        </div>
                      ) : (
                        '-'
                      )}
                    </td>
                    <td className="px-4 py-3 text-right font-mono font-semibold text-teal-800">
                      {s.closingDrawerBalance !== null && s.closingDrawerBalance !== undefined
                        ? formatMoney(s.closingDrawerBalance, currency)
                        : '-'}
                    </td>
                    <td
                      className={`px-4 py-3 text-right font-mono font-semibold ${
                        Number(s.variance || 0) < 0
                          ? 'text-red-700'
                          : Number(s.variance || 0) > 0
                            ? 'text-amber-700'
                            : 'text-slate-700'
                      }`}
                    >
                      {s.variance !== null ? formatMoney(s.variance, currency) : '-'}
                    </td>
                    <td className="px-4 py-3">
                      <span
                        className={`font-medium capitalize ${
                          s.status === 'open' ? 'text-emerald-700' : 'text-slate-600'
                        }`}
                      >
                        {s.status}
                      </span>
                    </td>
                  </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Close Register & Submit Cash Modal */}
      <Modal
        open={Boolean(closingRegister)}
        onClose={() => setClosingRegister(null)}
        title="Close Register & Submit Cash"
        subtitle="Record physical cash counted and cash handed over to the relevant authority. Remaining balance automatically becomes tomorrow's drawer opening float."
      >
        {closingRegister && (
          <form onSubmit={handleCloseRegister} className="space-y-4">
            <div className="p-3 bg-slate-50 border border-slate-200 rounded-lg text-xs space-y-1.5">
              <div className="flex justify-between">
                <span className="text-slate-600">Expected Drawer Cash</span>
                <span className="font-mono font-bold text-slate-900">
                  {formatMoney(closingRegister.expectedCash, currency)}
                </span>
              </div>
              <div className="flex justify-between text-[11px] text-slate-500 pt-1 border-t border-slate-200">
                <span>Other Payment Sales (M-Pesa / Card / Bank / Credit)</span>
                <span className="font-mono font-semibold text-teal-800">
                  {formatMoney(closingRegister.otherPaymentsTotal ?? '0', currency)}
                </span>
              </div>
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Physical Counted Cash ({currency})
              </label>
              <input
                type="number"
                step="0.01"
                min="0"
                required
                value={countedCash}
                onChange={(e) => setCountedCash(e.target.value)}
                className="w-full border border-slate-300 rounded-lg px-3 py-2 text-sm font-mono"
              />
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Cash Submitted to Authority ({currency})
                </label>
                <input
                  type="number"
                  step="0.01"
                  min="0"
                  max={Number.isFinite(countedNum) && countedNum >= 0 ? countedNum : undefined}
                  value={cashSubmitted}
                  onChange={(e) => setCashSubmitted(e.target.value)}
                  className="w-full border border-slate-300 rounded-lg px-3 py-2 text-sm font-mono"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Submitted To (Authority / Recipient)
                </label>
                <input
                  type="text"
                  value={submittedTo}
                  onChange={(e) => setSubmittedTo(e.target.value)}
                  placeholder="e.g., Owner, Manager, Safe, Bank"
                  className="w-full border border-slate-300 rounded-lg px-3 py-2 text-xs"
                />
              </div>
            </div>

            <div
              className={`p-3 rounded-lg border text-xs space-y-1.5 ${
                !isCloseAmountsValid && countedCash !== ''
                  ? 'bg-red-50 border-red-200 text-red-800'
                  : 'bg-teal-50 border-teal-200 text-teal-950'
              }`}
            >
              {closeVariance !== null && (
                <div className="flex justify-between">
                  <span className="text-slate-600">Register Variance vs Expected</span>
                  <span
                    className={`font-mono font-semibold ${
                      closeVariance < 0 ? 'text-red-700' : closeVariance > 0 ? 'text-amber-700' : 'text-slate-800'
                    }`}
                  >
                    {formatMoney(closeVariance, currency)}
                  </span>
                </div>
              )}
              <div className="flex justify-between font-semibold">
                <span>Next Day Cash in Drawer Box (Auto Carry-Over)</span>
                <span className="font-mono text-sm">
                  {nextDayDrawerBalance !== null ? formatMoney(nextDayDrawerBalance, currency) : 'Invalid'}
                </span>
              </div>
              {!isCloseAmountsValid && countedCash !== '' && (
                <p className="text-[11px] text-red-700">
                  Cash submitted cannot exceed physical counted cash or be negative.
                </p>
              )}
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Variance / Handover Notes
              </label>
              <textarea
                rows={2}
                value={varianceNotes}
                onChange={(e) => setVarianceNotes(e.target.value)}
                placeholder="Explain any overage, shortage, or handover reference..."
                className="w-full border border-slate-300 rounded-lg px-3 py-2 text-xs"
              />
            </div>
            <div className="flex justify-end gap-3 pt-2">
              <button
                type="button"
                onClick={() => setClosingRegister(null)}
                className="px-4 py-2 text-xs font-medium text-slate-700 border border-slate-300 rounded-lg"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={submitting || !isCloseAmountsValid}
                className="px-4 py-2 text-xs font-semibold text-white bg-slate-900 rounded-lg hover:bg-slate-800 disabled:bg-slate-300"
              >
                Confirm Register Close
              </button>
            </div>
          </form>
        )}
      </Modal>

      {/* Paid-Out Modal */}
      <Modal
        open={Boolean(paidOutRegister)}
        onClose={() => setPaidOutRegister(null)}
        title="Record Drawer Paid-Out"
        subtitle="Log petty cash paid out from the active register drawer."
      >
        <form onSubmit={handlePaidOut} className="space-y-4">
          <div className="p-3 bg-slate-50 border border-slate-200 rounded-lg flex items-center justify-between text-xs">
            <span className="text-slate-600">Available Cash in Drawer</span>
            <span className="font-mono font-bold text-slate-900">
              {formatMoney(availablePaidOutCash, currency)}
            </span>
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">Amount ({currency})</label>
            <input
              type="number"
              step="0.01"
              min="0.01"
              max={availablePaidOutCash > 0 ? availablePaidOutCash.toFixed(2) : undefined}
              required
              value={paidOutAmount}
              onChange={(e) => setPaidOutAmount(e.target.value)}
              className="w-full border border-slate-300 rounded-lg px-3 py-2 text-sm font-mono"
            />
            {availablePaidOutCash <= 0 && (
              <p className="mt-1.5 text-[11px] text-red-700">
                Drawer has no available cash. A cash drawer balance cannot go negative.
              </p>
            )}
            {availablePaidOutCash > 0 && paidOutAmount !== '' && Number.isFinite(paidOutNum) && paidOutNum > availablePaidOutCash + 0.0001 && (
              <p className="mt-1.5 text-[11px] text-red-700">
                Paid-out cannot exceed available drawer cash ({formatMoney(availablePaidOutCash, currency)}).
              </p>
            )}
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">Mandatory Reason</label>
            <input
              type="text"
              required
              value={paidOutReason}
              onChange={(e) => setPaidOutReason(e.target.value)}
              placeholder="e.g., Boda boda delivery dispatch fee"
              className="w-full border border-slate-300 rounded-lg px-3 py-2 text-xs"
            />
          </div>
          <div className="flex justify-end gap-3 pt-2">
            <button
              type="button"
              onClick={() => setPaidOutRegister(null)}
              className="px-4 py-2 text-xs font-medium text-slate-700 border border-slate-300 rounded-lg"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={submitting || !isPaidOutAmountValid}
              className="px-4 py-2 text-xs font-semibold text-white bg-teal-700 rounded-lg hover:bg-teal-800 disabled:bg-slate-300"
            >
              Save Paid-Out
            </button>
          </div>
        </form>
      </Modal>
    </div>
  );
}
