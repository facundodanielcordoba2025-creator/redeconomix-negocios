'use client';

import React, { useMemo, useState } from 'react';
import Link from 'next/link';
import {
  ArrowLeft,
  Calendar as CalendarIcon,
  ChevronLeft,
  ChevronRight,
  Plus,
  CheckCircle2,
  Clock,
  AlertTriangle,
  Wallet,
  CalendarClock,
  Trash2,
  Edit2,
  Repeat,
  Banknote,
  FileText,
  Loader2,
  ArrowRightLeft,
  Check,
  ShieldAlert,
  SlidersHorizontal,
  List,
  LayoutGrid,
  Truck,
} from 'lucide-react';
import {
  addDays,
  addMonths,
  endOfMonth,
  endOfWeek,
  format,
  isSameDay,
  isSameMonth,
  parseISO,
  startOfDay,
  startOfMonth,
  startOfWeek,
  subMonths,
} from 'date-fns';
import { es } from 'date-fns/locale';
import {
  collection,
  deleteDoc,
  doc,
  increment,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
  writeBatch,
} from 'firebase/firestore';
import { useCollection, useDoc, useFirestore, useMemoFirebase, useUser } from '@/firebase';
import { useRole } from '@/hooks/use-role';
import { RoleGuard } from '@/components/role-guard';
import { useToast } from '@/hooks/use-toast';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Badge } from '@/components/ui/badge';
import { Checkbox } from '@/components/ui/checkbox';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { cn } from '@/lib/utils';

type PaymentCategory = 'PEDIDO_MERCADERIA' | 'PROVEEDOR' | 'SERVICIO' | 'ALQUILER' | 'SUELDO' | 'OTRO';
type EntryKind = 'PAYMENT' | 'MERCHANDISE_ORDER';
type RecurrenceType = 'NONE' | 'WEEKLY' | 'BIWEEKLY' | 'MONTHLY';
type ScheduledStatus = 'PENDING' | 'PAID';

interface ScheduledPayment {
  id: string;
  ownerId: string;
  recordType: 'SCHEDULED_PAYMENT';
  entryKind?: EntryKind;
  providerName: string;
  concept: string;
  category: PaymentCategory;
  amount: number;
  paidAmount?: number;
  isEstimated?: boolean;
  dueDate: string; // yyyy-MM-dd
  status: ScheduledStatus;
  paymentMethod?: 'cash' | 'transfer';
  deductedFromCash?: boolean;
  paidAt?: string;
  notes?: string;
  recurrence?: RecurrenceType;
  isUrgentOverride?: boolean;
  linkedPurchaseOrderId?: string;
  source?: 'CALENDAR' | 'INVOICE';
  invoiceNumber?: string;
  createdAt?: any;
  updatedAt?: any;
}

interface CalendarConfigDoc {
  dailyLimit?: number;
  dailyOverrides?: Record<string, number>;
}

const DEFAULT_DAILY_LIMIT = 50000;

const CATEGORY_LABELS: Record<PaymentCategory, string> = {
  PEDIDO_MERCADERIA: 'Pedido de mercadería',
  PROVEEDOR: 'Proveedor / Mercadería',
  SERVICIO: 'Servicio (Luz, Agua, Internet)',
  ALQUILER: 'Alquiler',
  SUELDO: 'Sueldo / Personal',
  OTRO: 'Otro gasto',
};

const WEEK_DAYS = ['Lun', 'Mar', 'Mié', 'Jue', 'Vie', 'Sáb', 'Dom'];

function roundMoney(val: unknown): number {
  const num = Number(val);
  if (!Number.isFinite(num)) return 0;
  return Math.round(num * 100) / 100;
}

function formatARS(val: number): string {
  const clean = roundMoney(val);
  const hasCents = Math.abs(clean % 1) > 0.001;
  return new Intl.NumberFormat('es-AR', {
    style: 'currency',
    currency: 'ARS',
    minimumFractionDigits: hasCents ? 2 : 0,
    maximumFractionDigits: 2,
  }).format(clean);
}

function formatCompactARS(val: number): string {
  const clean = roundMoney(val);
  if (clean >= 1_000_000) return `$${(clean / 1_000_000).toFixed(1).replace('.0', '').replace('.', ',')}M`;
  if (clean >= 1_000) {
    const k = clean / 1_000;
    const str = Number.isInteger(k) ? String(k) : k.toFixed(1).replace('.0', '').replace('.', ',');
    return `$${str}k`;
  }
  return `$${Math.round(clean)}`;
}

function numberToMoneyInput(val: number): string {
  const clean = roundMoney(val);
  if (!clean) return '';
  const hasCents = Math.abs(clean % 1) > 0.001;
  return new Intl.NumberFormat('es-AR', {
    minimumFractionDigits: hasCents ? 2 : 0,
    maximumFractionDigits: 2,
  }).format(clean);
}

function sanitizeMoneyInput(raw: string): string {
  const cleaned = raw.replace(/[^0-9,]/g, '');
  if (!cleaned) return '';

  const parts = cleaned.split(',');
  const intDigits = parts[0].replace(/^0+(?=\d)/, '');
  const formattedInt = intDigits
    ? Number(intDigits).toLocaleString('es-AR')
    : parts.length > 1
      ? '0'
      : '';

  if (parts.length > 1) {
    const decDigits = parts[1].slice(0, 2);
    return `${formattedInt},${decDigits}`;
  }
  return formattedInt;
}

function parseMoneyInput(formatted: string): number {
  if (!formatted) return 0;
  const normalized = formatted.replace(/\./g, '').replace(',', '.');
  return roundMoney(parseFloat(normalized));
}

const INPUT_CLASS =
  'h-11 rounded-xl bg-slate-50 border-slate-200 font-semibold text-slate-950 focus-visible:ring-2 focus-visible:ring-slate-900/15 focus-visible:border-slate-900 focus-visible:ring-offset-0';

const SELECT_TRIGGER_CLASS =
  'h-11 rounded-xl bg-slate-50 border-slate-200 font-semibold text-xs text-slate-950 focus:ring-2 focus:ring-slate-900/15 focus:border-slate-900 focus:ring-offset-0';

export default function CalendarioPagosPage() {
  const { user } = useUser();
  const firestore = useFirestore();
  const { effectiveRetailerId, employee } = useRole();
  const targetOwnerId = effectiveRetailerId || user?.uid;
  const { toast } = useToast();

  const today = useMemo(() => startOfDay(new Date()), []);
  const todayStr = useMemo(() => format(today, 'yyyy-MM-dd'), [today]);

  // Calendar navigation & view state
  const [currentMonth, setCurrentMonth] = useState<Date>(() => startOfMonth(new Date()));
  const [selectedDateStr, setSelectedDateStr] = useState<string>(todayStr);
  const [listFilter, setListFilter] = useState<'DAY' | 'PENDING' | 'PAID'>('DAY');
  const [viewMode, setViewMode] = useState<'CALENDAR' | 'LIST'>('CALENDAR');

  // Create / Edit modal state
  const [isFormOpen, setIsFormOpen] = useState(false);
  const [editingItem, setEditingItem] = useState<ScheduledPayment | null>(null);
  const [entryKind, setEntryKind] = useState<EntryKind>('PAYMENT');
  const [providerName, setProviderName] = useState('');
  const [concept, setConcept] = useState('');
  const [category, setCategory] = useState<PaymentCategory>('PROVEEDOR');
  const [amountInput, setAmountInput] = useState('');
  const [isEstimated, setIsEstimated] = useState(true);
  const [dueDateInput, setDueDateInput] = useState(todayStr);
  const [recurrence, setRecurrence] = useState<RecurrenceType>('NONE');
  const [notes, setNotes] = useState('');
  const [allowUrgencyOverride, setAllowUrgencyOverride] = useState(false);
  const [isSaving, setIsSaving] = useState(false);

  // Daily Limit config modal state
  const [isLimitModalOpen, setIsLimitModalOpen] = useState(false);
  const [limitScope, setLimitScope] = useState<'GLOBAL' | 'DAY'>('GLOBAL');
  const [limitTargetDate, setLimitTargetDate] = useState<string>(todayStr);
  const [limitInput, setLimitInput] = useState('');
  const [isSavingLimit, setIsSavingLimit] = useState(false);

  // Pay modal state
  const [payingItem, setPayingItem] = useState<ScheduledPayment | null>(null);
  const [payAmountInput, setPayAmountInput] = useState('');
  const [payMethod, setPayMethod] = useState<'cash' | 'transfer'>('cash');
  const [deductFromCash, setDeductFromCash] = useState(true);
  const [rescheduleRemainder, setRescheduleRemainder] = useState(true);
  const [remainderDateInput, setRemainderDateInput] = useState(() =>
    format(addDays(new Date(), 3), 'yyyy-MM-dd')
  );
  const [isPaying, setIsPaying] = useState(false);

  // Reschedule modal state
  const [reschedulingItem, setReschedulingItem] = useState<ScheduledPayment | null>(null);
  const [newDueDateInput, setNewDueDateInput] = useState(todayStr);
  const [rescheduleUrgencyOverride, setRescheduleUrgencyOverride] = useState(false);
  const [isRescheduling, setIsRescheduling] = useState(false);

  // 0. Daily limit config document (stored safely in retailer_daily_operations with deterministic ID)
  const configDocRef = useMemoFirebase(() => {
    if (!firestore || !user || !targetOwnerId) return null;
    return doc(firestore, 'retailer_daily_operations', `payment_calendar_config_${targetOwnerId}`);
  }, [firestore, user, targetOwnerId]);
  const { data: calendarConfig } = useDoc<CalendarConfigDoc>(configDocRef);

  const dailyLimit = useMemo(() => {
    const val = roundMoney(calendarConfig?.dailyLimit);
    return val > 0 ? val : DEFAULT_DAILY_LIMIT;
  }, [calendarConfig?.dailyLimit]);

  const dailyOverrides = useMemo<Record<string, number>>(() => {
    return calendarConfig?.dailyOverrides || {};
  }, [calendarConfig?.dailyOverrides]);

  const getLimitForDate = (dateStr: string): { limit: number; isCustomDay: boolean } => {
    const custom = roundMoney(dailyOverrides[dateStr]);
    if (custom > 0) {
      return { limit: custom, isCustomDay: true };
    }
    return { limit: dailyLimit, isCustomDay: false };
  };

  // 1. Scheduled payments query
  const scheduledQuery = useMemoFirebase(() => {
    if (!firestore || !user || !targetOwnerId) return null;
    return query(
      collection(firestore, 'retailer_daily_operations'),
      where('ownerId', '==', targetOwnerId),
      where('recordType', '==', 'SCHEDULED_PAYMENT')
    );
  }, [firestore, user, targetOwnerId]);
  const { data: rawScheduled, isLoading: isLoadingScheduled } = useCollection<ScheduledPayment>(scheduledQuery);

  // 2. Purchase invoices with dueDate (synced from Contabilidad)
  const invoicesQuery = useMemoFirebase(() => {
    if (!firestore || !user || !targetOwnerId) return null;
    return query(
      collection(firestore, 'retailer_daily_operations'),
      where('ownerId', '==', targetOwnerId),
      where('recordType', '==', 'PURCHASE_INVOICE')
    );
  }, [firestore, user, targetOwnerId]);
  const { data: rawInvoices } = useCollection<any>(invoicesQuery);

  // 3. Saved suppliers for autocomplete
  const suppliersQuery = useMemoFirebase(() => {
    if (!firestore || !user || !targetOwnerId) return null;
    return query(
      collection(firestore, 'retailer_providers'),
      where('ownerId', '==', targetOwnerId)
    );
  }, [firestore, user, targetOwnerId]);
  const { data: suppliers } = useCollection<any>(suppliersQuery);

  // 4. Open shifts & retailer operations
  const openShiftsQuery = useMemoFirebase(() => {
    if (!firestore || !user || !targetOwnerId) return null;
    return query(
      collection(firestore, 'retailer_shifts'),
      where('retailerId', '==', targetOwnerId),
      where('status', '==', 'open')
    );
  }, [firestore, user, targetOwnerId]);
  const { data: openShifts } = useCollection<any>(openShiftsQuery);

  const retailerOpsQuery = useMemoFirebase(() => {
    if (!firestore || !user || !targetOwnerId) return null;
    return query(
      collection(firestore, 'retailer_daily_operations'),
      where('retailerId', '==', targetOwnerId)
    );
  }, [firestore, user, targetOwnerId]);
  const { data: allRetailerOps } = useCollection<any>(retailerOpsQuery);

  const branchesQuery = useMemoFirebase(() => {
    if (!firestore || !user || !targetOwnerId) return null;
    return query(
      collection(firestore, 'retailer_branches'),
      where('retailerId', '==', targetOwnerId)
    );
  }, [firestore, user, targetOwnerId]);
  const { data: branches } = useCollection<any>(branchesQuery);

  // Compute real cash in active shift(s) / today
  const cashRadar = useMemo(() => {
    const activeShift = openShifts && openShifts.length > 0 ? openShifts[0] : null;
    const initialCash = (openShifts || []).reduce((acc, s) => acc + roundMoney(s.initialCash), 0);

    const todayMs = today.getTime();
    let sinceMs = todayMs;
    if (openShifts && openShifts.length > 0) {
      const shiftTimes = openShifts
        .map((s: any) => (s.startTime ? new Date(s.startTime).getTime() : todayMs))
        .filter((t: number) => Number.isFinite(t));
      if (shiftTimes.length > 0) {
        sinceMs = Math.min(...shiftTimes) - 60000;
      }
    }

    let cashIn = 0;
    let cashOut = 0;

    (allRetailerOps || []).forEach((op: any) => {
      if (op.status === 'voided' || op.status === 'refunded') return;
      const opMs = op.createdAt?.toMillis
        ? op.createdAt.toMillis()
        : op.date
          ? new Date(op.date).getTime()
          : 0;
      if (opMs < sinceMs) return;

      const amt = roundMoney(op.total || op.amount || op.totalAmount);
      if (op.type === 'expense') {
        if (!op.paymentMethod || op.paymentMethod === 'cash' || op.paymentMethod === 'efectivo') {
          cashOut += amt;
        }
      } else if (op.type === 'sale' || op.type === 'credit_sale' || op.type === 'checkout') {
        if (op.paymentMethod === 'mixed' && op.splitDetails) {
          cashIn += roundMoney(op.splitDetails.cash);
        } else if (op.paymentMethod === 'cash' || op.paymentMethod === 'efectivo') {
          cashIn += amt;
        }
      }
    });

    const availableCash = Math.max(0, roundMoney(initialCash + cashIn - cashOut));
    return {
      hasOpenShift: Boolean(activeShift),
      activeShift,
      initialCash,
      cashIn: roundMoney(cashIn),
      cashOut: roundMoney(cashOut),
      availableCash,
    };
  }, [openShifts, allRetailerOps, today]);

  // Merge manual scheduled payments + pending invoices from Contabilidad
  const allPayments = useMemo<ScheduledPayment[]>(() => {
    const manual: ScheduledPayment[] = (rawScheduled || []).map((item) => ({
      ...item,
      source: 'CALENDAR',
      amount: roundMoney(item.amount),
      paidAmount: item.paidAmount !== undefined && item.paidAmount !== null ? roundMoney(item.paidAmount) : undefined,
    }));

    const fromInvoices: ScheduledPayment[] = (rawInvoices || [])
      .filter((inv: any) => inv.dueDate && roundMoney(inv.remainingAmount) > 0 && inv.paymentStatus !== 'PAID')
      .map((inv: any) => ({
        id: `inv_${inv.id}`,
        ownerId: inv.ownerId,
        recordType: 'SCHEDULED_PAYMENT',
        providerName: inv.supplierName || 'Proveedor',
        concept: `Factura ${inv.invoiceType || ''} ${inv.invoiceNumber || ''}`.trim(),
        category: 'PROVEEDOR',
        amount: roundMoney(inv.remainingAmount ?? inv.totalAmount),
        isEstimated: false,
        dueDate: String(inv.dueDate).slice(0, 10),
        status: 'PENDING',
        notes: inv.notes || '',
        source: 'INVOICE',
        invoiceNumber: inv.invoiceNumber,
      }));

    return [...manual, ...fromInvoices].sort((a, b) => {
      if (a.dueDate !== b.dueDate) return a.dueDate.localeCompare(b.dueDate);
      if (a.status !== b.status) return a.status === 'PENDING' ? -1 : 1;
      return b.amount - a.amount;
    });
  }, [rawScheduled, rawInvoices]);

  // Group payments by date string yyyy-MM-dd
  const paymentsByDate = useMemo(() => {
    const map = new Map<string, ScheduledPayment[]>();
    allPayments.forEach((p) => {
      const list = map.get(p.dueDate) || [];
      list.push(p);
      map.set(p.dueDate, list);
    });
    return map;
  }, [allPayments]);

  // Helper: sum of pending payments on a given date (optionally excluding one item id)
  const getPendingSumForDate = (dateStr: string, excludeId?: string): number => {
    const items = paymentsByDate.get(dateStr) || [];
    return roundMoney(
      items
        .filter((i) => i.status === 'PENDING' && i.id !== excludeId)
        .reduce((acc, i) => acc + i.amount, 0)
    );
  };

  // Helper: find next date (within next 30 days) where adding `amount` fits within that day's limit
  const findNextAvailableDate = (startDateStr: string, neededAmount: number, excludeId?: string): { dateStr: string; freeRoom: number } | null => {
    if (neededAmount <= 0) return null;
    const base = parseISO(startDateStr || todayStr);
    const startSearch = base < today ? today : base;
    for (let offset = 1; offset <= 30; offset++) {
      const candidateStr = format(addDays(startSearch, offset), 'yyyy-MM-dd');
      const used = getPendingSumForDate(candidateStr, excludeId);
      const { limit } = getLimitForDate(candidateStr);
      const freeRoom = roundMoney(limit - used);
      if (freeRoom >= neededAmount) {
        return { dateStr: candidateStr, freeRoom };
      }
    }
    return null;
  };

  // Metrics for top summary cards (Resto del mes + Acumulado pagado por proveedor)
  const metrics = useMemo(() => {
    const monthStartStr = format(startOfMonth(currentMonth), 'yyyy-MM-dd');
    const monthEndStr = format(endOfMonth(currentMonth), 'yyyy-MM-dd');
    const isViewingCurrentMonth = isSameMonth(currentMonth, today);
    const pendingFromStr = isViewingCurrentMonth ? todayStr : monthStartStr;

    let overdueTotal = 0;
    let overdueCount = 0;
    let restOfMonthPendingTotal = 0;
    let restOfMonthPendingCount = 0;
    let monthPaidTotal = 0;
    let monthPaidCount = 0;

    const paidByProviderMap = new Map<string, { name: string; total: number; count: number }>();

    allPayments.forEach((p) => {
      if (p.status === 'PAID') {
        const refDateStr = p.paidAt ? p.paidAt.slice(0, 10) : p.dueDate;
        if (refDateStr >= monthStartStr && refDateStr <= monthEndStr) {
          const amt = roundMoney(p.paidAmount ?? p.amount);
          monthPaidTotal += amt;
          monthPaidCount++;
          const rawName = (p.providerName || 'Sin proveedor').trim();
          const normKey = rawName.toLowerCase();
          const prev = paidByProviderMap.get(normKey);
          if (prev) {
            prev.total = roundMoney(prev.total + amt);
            prev.count += 1;
          } else {
            paidByProviderMap.set(normKey, { name: rawName, total: amt, count: 1 });
          }
        }
        return;
      }

      if (p.dueDate < todayStr) {
        overdueTotal += p.amount;
        overdueCount++;
      }

      if (p.dueDate >= pendingFromStr && p.dueDate <= monthEndStr) {
        restOfMonthPendingTotal += p.amount;
        restOfMonthPendingCount++;
      }
    });

    const paidByProvider = Array.from(paidByProviderMap.values()).sort((a, b) => b.total - a.total);

    return {
      overdueTotal: roundMoney(overdueTotal),
      overdueCount,
      restOfMonthPendingTotal: roundMoney(restOfMonthPendingTotal),
      restOfMonthPendingCount,
      monthPaidTotal: roundMoney(monthPaidTotal),
      monthPaidCount,
      paidByProvider,
      isViewingCurrentMonth,
    };
  }, [allPayments, today, todayStr, currentMonth]);

  // Calendar grid days (Monday to Sunday)
  const calendarDays = useMemo(() => {
    const start = startOfWeek(startOfMonth(currentMonth), { weekStartsOn: 1 });
    const end = endOfWeek(endOfMonth(currentMonth), { weekStartsOn: 1 });
    const days: Date[] = [];
    let d = start;
    while (d <= end) {
      days.push(d);
      d = addDays(d, 1);
    }
    return days;
  }, [currentMonth]);

  // Displayed list according to active filter
  const visiblePayments = useMemo(() => {
    if (listFilter === 'DAY') {
      return paymentsByDate.get(selectedDateStr) || [];
    }
    if (listFilter === 'PENDING') {
      return allPayments.filter((p) => p.status === 'PENDING');
    }
    return allPayments
      .filter((p) => p.status === 'PAID')
      .sort((a, b) => (b.paidAt || b.dueDate).localeCompare(a.paidAt || a.dueDate));
  }, [listFilter, paymentsByDate, selectedDateStr, allPayments]);

  // Selected day limit & paid status
  const selectedDayBudget = useMemo(() => {
    const used = getPendingSumForDate(selectedDateStr);
    const dayItems = paymentsByDate.get(selectedDateStr) || [];
    const paidTotal = roundMoney(
      dayItems
        .filter((i) => i.status === 'PAID')
        .reduce((acc, i) => acc + roundMoney(i.paidAmount ?? i.amount), 0)
    );
    const { limit, isCustomDay } = getLimitForDate(selectedDateStr);
    const remaining = roundMoney(limit - used);
    const excess = Math.max(0, roundMoney(used - limit));
    const percent = limit > 0 ? Math.min(100, Math.round((used / limit) * 100)) : 0;
    return { used, paidTotal, limit, isCustomDay, remaining, excess, isOverLimit: used > limit, percent };
  }, [selectedDateStr, paymentsByDate, dailyLimit, dailyOverrides]);

  // Live check inside Create/Edit Modal
  const formLimitCheck = useMemo(() => {
    const enteringAmt = parseMoneyInput(amountInput);
    const existingOnDay = getPendingSumForDate(dueDateInput, editingItem?.id);
    const projectedTotal = roundMoney(existingOnDay + enteringAmt);
    const { limit, isCustomDay } = getLimitForDate(dueDateInput);
    const excess = Math.max(0, roundMoney(projectedTotal - limit));
    const isOver = enteringAmt > 0 && projectedTotal > limit;
    const suggestion = isOver ? findNextAvailableDate(dueDateInput, enteringAmt, editingItem?.id) : null;
    return { existingOnDay, projectedTotal, limit, isCustomDay, excess, isOver, suggestion };
  }, [amountInput, dueDateInput, editingItem?.id, paymentsByDate, dailyLimit, dailyOverrides]);

  // Live check inside Reschedule Modal
  const rescheduleLimitCheck = useMemo(() => {
    if (!reschedulingItem || !newDueDateInput) return null;
    const existingOnTarget = getPendingSumForDate(newDueDateInput, reschedulingItem.id);
    const projectedTotal = roundMoney(existingOnTarget + reschedulingItem.amount);
    const { limit } = getLimitForDate(newDueDateInput);
    const excess = Math.max(0, roundMoney(projectedTotal - limit));
    const isOver = projectedTotal > limit;
    const suggestion = isOver ? findNextAvailableDate(newDueDateInput, reschedulingItem.amount, reschedulingItem.id) : null;
    return { existingOnTarget, projectedTotal, limit, excess, isOver, suggestion };
  }, [reschedulingItem, newDueDateInput, paymentsByDate, dailyLimit, dailyOverrides]);

  // Open Limit Config Modal (global or single-day emergency override)
  const openLimitModal = (scope: 'GLOBAL' | 'DAY', targetDate?: string) => {
    const dt = targetDate || selectedDateStr;
    setLimitScope(scope);
    setLimitTargetDate(dt);
    if (scope === 'GLOBAL') {
      setLimitInput(numberToMoneyInput(dailyLimit));
    } else {
      const currentDayLimit = getLimitForDate(dt).limit;
      const dayUsed = getPendingSumForDate(dt);
      setLimitInput(numberToMoneyInput(Math.max(currentDayLimit, dayUsed)));
    }
    setIsLimitModalOpen(true);
  };

  const handleSaveLimit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!firestore || !configDocRef || !targetOwnerId) return;
    const val = parseMoneyInput(limitInput);
    if (!val || val <= 0) {
      toast({ title: 'Tope inválido', description: 'Ingresá un monto máximo mayor a $0.', variant: 'destructive' });
      return;
    }

    setIsSavingLimit(true);
    try {
      if (limitScope === 'GLOBAL') {
        await setDoc(
          configDocRef,
          {
            ownerId: targetOwnerId,
            recordType: 'CALENDAR_CONFIG',
            dailyLimit: val,
            updatedAt: serverTimestamp(),
          },
          { merge: true }
        );
        toast({
          title: 'Tope diario actualizado',
          description: `Nuevo máximo por día: ${formatARS(val)}.`,
        });
      } else {
        const updatedOverrides = { ...dailyOverrides, [limitTargetDate]: val };
        await setDoc(
          configDocRef,
          {
            ownerId: targetOwnerId,
            recordType: 'CALENDAR_CONFIG',
            dailyLimit,
            dailyOverrides: updatedOverrides,
            updatedAt: serverTimestamp(),
          },
          { merge: true }
        );
        toast({
          title: 'Excepción de urgencia guardada',
          description: `Tope ampliado a ${formatARS(val)} solo para el ${format(parseISO(limitTargetDate), "d 'de' MMMM", { locale: es })}.`,
        });
      }
      setIsLimitModalOpen(false);
    } catch (err: any) {
      toast({ title: 'Error al guardar tope', description: err.message, variant: 'destructive' });
    } finally {
      setIsSavingLimit(false);
    }
  };

  const handleResetDayOverride = async (dateStr: string) => {
    if (!firestore || !configDocRef || !targetOwnerId) return;
    try {
      const updatedOverrides = { ...dailyOverrides };
      delete updatedOverrides[dateStr];
      await setDoc(
        configDocRef,
        {
          ownerId: targetOwnerId,
          recordType: 'CALENDAR_CONFIG',
          dailyLimit,
          dailyOverrides: updatedOverrides,
          updatedAt: serverTimestamp(),
        },
        { merge: true }
      );
      toast({ title: 'Volvió al tope diario normal', description: `Tope: ${formatARS(dailyLimit)}.` });
      setIsLimitModalOpen(false);
    } catch (err: any) {
      toast({ title: 'Error', description: err.message, variant: 'destructive' });
    }
  };

  // Open Create Modal
  const openCreateModal = (dateOverride?: string, kind: EntryKind = 'PAYMENT') => {
    setEditingItem(null);
    setEntryKind(kind);
    setProviderName('');
    setConcept('');
    setCategory(kind === 'MERCHANDISE_ORDER' ? 'PEDIDO_MERCADERIA' : 'PROVEEDOR');
    setAmountInput('');
    setIsEstimated(true);
    setDueDateInput(dateOverride || selectedDateStr || todayStr);
    setRecurrence('NONE');
    setNotes('');
    setAllowUrgencyOverride(false);
    setIsFormOpen(true);
  };

  // Open Edit Modal
  const openEditModal = (item: ScheduledPayment) => {
    if (item.source === 'INVOICE') return;
    const isOrder = item.entryKind === 'MERCHANDISE_ORDER' || item.category === 'PEDIDO_MERCADERIA';
    setEditingItem(item);
    setEntryKind(isOrder ? 'MERCHANDISE_ORDER' : 'PAYMENT');
    setProviderName(item.providerName || '');
    setConcept(item.concept || '');
    setCategory(item.category || (isOrder ? 'PEDIDO_MERCADERIA' : 'PROVEEDOR'));
    setAmountInput(numberToMoneyInput(item.amount));
    setIsEstimated(Boolean(item.isEstimated));
    setDueDateInput(item.dueDate || todayStr);
    setRecurrence('NONE');
    setNotes(item.notes || '');
    setAllowUrgencyOverride(false);
    setIsFormOpen(true);
  };

  // Save Create / Edit
  const handleSavePayment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!firestore || !user || !targetOwnerId) return;

    const amountVal = parseMoneyInput(amountInput);
    if (!providerName.trim()) {
      toast({
        title: entryKind === 'MERCHANDISE_ORDER' ? 'Falta el proveedor del pedido' : 'Falta el proveedor o concepto',
        description: 'Indicá el nombre del proveedor o destinatario.',
        variant: 'destructive',
      });
      return;
    }
    if (!amountVal || amountVal <= 0) {
      toast({
        title: 'Monto inválido',
        description: 'Ingresá un monto a contemplar mayor a $0.',
        variant: 'destructive',
      });
      return;
    }

    if (formLimitCheck.isOver && !allowUrgencyOverride) {
      toast({
        title: `Supera el tope diario de ${formatARS(formLimitCheck.limit)}`,
        description: 'Elegí otro día disponible o tildá "Autorizar por urgencia" para permitirlo.',
        variant: 'destructive',
      });
      return;
    }

    const effectiveCategory: PaymentCategory =
      entryKind === 'MERCHANDISE_ORDER' ? 'PEDIDO_MERCADERIA' : category;
    const effectiveConcept =
      concept.trim() ||
      (entryKind === 'MERCHANDISE_ORDER'
        ? `Llega pedido de ${providerName.trim()}`
        : CATEGORY_LABELS[effectiveCategory]);

    setIsSaving(true);
    try {
      if (editingItem) {
        await updateDoc(doc(firestore, 'retailer_daily_operations', editingItem.id), {
          entryKind,
          providerName: providerName.trim(),
          concept: effectiveConcept,
          category: effectiveCategory,
          amount: amountVal,
          isEstimated,
          dueDate: dueDateInput,
          notes: notes.trim(),
          isUrgentOverride: formLimitCheck.isOver && allowUrgencyOverride,
          updatedAt: serverTimestamp(),
        });
        toast({ title: entryKind === 'MERCHANDISE_ORDER' ? 'Pedido actualizado' : 'Pago actualizado' });
      } else {
        const baseDate = parseISO(dueDateInput);
        const datesToCreate: string[] = [dueDateInput];
        if (recurrence === 'WEEKLY') {
          for (let i = 1; i <= 3; i++) datesToCreate.push(format(addDays(baseDate, i * 7), 'yyyy-MM-dd'));
        } else if (recurrence === 'BIWEEKLY') {
          for (let i = 1; i <= 3; i++) datesToCreate.push(format(addDays(baseDate, i * 14), 'yyyy-MM-dd'));
        } else if (recurrence === 'MONTHLY') {
          for (let i = 1; i <= 2; i++) datesToCreate.push(format(addMonths(baseDate, i), 'yyyy-MM-dd'));
        }

        const batch = writeBatch(firestore);
        datesToCreate.forEach((dt) => {
          const ref = doc(collection(firestore, 'retailer_daily_operations'));
          batch.set(ref, {
            id: ref.id,
            ownerId: targetOwnerId,
            recordType: 'SCHEDULED_PAYMENT',
            entryKind,
            providerName: providerName.trim(),
            concept: effectiveConcept,
            category: effectiveCategory,
            amount: amountVal,
            isEstimated,
            dueDate: dt,
            status: 'PENDING',
            recurrence,
            notes: notes.trim(),
            isUrgentOverride: formLimitCheck.isOver && allowUrgencyOverride,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
        });
        await batch.commit();

        toast({
          title:
            entryKind === 'MERCHANDISE_ORDER'
              ? 'Pedido agendado en el calendario'
              : datesToCreate.length > 1
                ? `Se agendaron ${datesToCreate.length} pagos`
                : 'Pago agendado',
          description: `${providerName.trim()} · Contemplar ${formatARS(amountVal)}`,
        });
      }

      setSelectedDateStr(dueDateInput);
      setIsFormOpen(false);
    } catch (err: any) {
      console.error(err);
      toast({ title: 'Error al guardar', description: err.message, variant: 'destructive' });
    } finally {
      setIsSaving(false);
    }
  };

  // Open Pay Confirmation Modal
  const openPayModal = (item: ScheduledPayment) => {
    setPayingItem(item);
    setPayAmountInput(numberToMoneyInput(item.amount));
    setPayMethod('cash');
    setDeductFromCash(cashRadar.hasOpenShift);
    setRescheduleRemainder(true);
    setRemainderDateInput(format(addDays(new Date(), 3), 'yyyy-MM-dd'));
  };

  // Confirm Payment
  const handleConfirmPay = async () => {
    if (!firestore || !user || !targetOwnerId || !payingItem) return;

    const paidVal = parseMoneyInput(payAmountInput);
    if (!paidVal || paidVal <= 0) {
      toast({ title: 'Monto inválido', description: 'Ingresá el monto efectivamente pagado.', variant: 'destructive' });
      return;
    }

    setIsPaying(true);
    try {
      const batch = writeBatch(firestore);
      const isPartial = paidVal < roundMoney(payingItem.amount - 0.01);
      const remainder = Math.max(0, roundMoney(payingItem.amount - paidVal));

      if (payingItem.source === 'INVOICE') {
        const realInvoiceId = payingItem.id.replace('inv_', '');
        const invDoc = (rawInvoices || []).find((i: any) => i.id === realInvoiceId);
        if (invDoc) {
          const newAmountPaid = roundMoney(roundMoney(invDoc.amountPaid) + paidVal);
          const totalInv = roundMoney(invDoc.totalAmount || payingItem.amount);
          const newRemaining = Math.max(0, roundMoney(totalInv - newAmountPaid));
          batch.update(doc(firestore, 'retailer_daily_operations', realInvoiceId), {
            amountPaid: newAmountPaid,
            remainingAmount: newRemaining,
            paymentStatus: newRemaining <= 0 ? 'PAID' : 'PARTIAL',
            paymentMethod: payMethod === 'cash' ? 'EFECTIVO' : 'TRANSFERENCIA',
            ...(isPartial && rescheduleRemainder ? { dueDate: remainderDateInput } : {}),
            updatedAt: serverTimestamp(),
          });
        }
      } else {
        batch.update(doc(firestore, 'retailer_daily_operations', payingItem.id), {
          status: 'PAID',
          paidAmount: paidVal,
          paymentMethod: payMethod,
          deductedFromCash: payMethod === 'cash' && deductFromCash,
          paidAt: new Date().toISOString(),
          updatedAt: serverTimestamp(),
        });

        if (isPartial && remainder > 0 && rescheduleRemainder) {
          const remRef = doc(collection(firestore, 'retailer_daily_operations'));
          batch.set(remRef, {
            id: remRef.id,
            ownerId: targetOwnerId,
            recordType: 'SCHEDULED_PAYMENT',
            providerName: payingItem.providerName,
            concept: `Saldo pendiente - ${payingItem.concept || CATEGORY_LABELS[payingItem.category]}`,
            category: payingItem.category,
            amount: remainder,
            isEstimated: false,
            dueDate: remainderDateInput,
            status: 'PENDING',
            recurrence: 'NONE',
            notes: `Saldo restante de pago parcial (${formatARS(paidVal)} pagados el ${format(new Date(), 'dd/MM')})`,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
        }
        if (payingItem.linkedPurchaseOrderId && !isPartial) {
          batch.update(doc(firestore, 'retailer_purchase_orders', payingItem.linkedPurchaseOrderId), {
            status: 'Recibido',
            paidAt: new Date().toISOString(),
            paidAmount: paidVal,
            updatedAt: serverTimestamp(),
          });
        }
      }

      if (payMethod === 'cash' && deductFromCash) {
        const targetBranch = cashRadar.activeShift?.branchId || employee?.branchId || 'central';
        const centralBranch = branches?.find((b: any) => b.isCentral);
        const normalizedBranchId = targetBranch === 'central' && centralBranch?.id ? centralBranch.id : targetBranch;

        const expenseRef = doc(collection(firestore, 'retailer_daily_operations'));
        batch.set(expenseRef, {
          id: expenseRef.id,
          retailerId: targetOwnerId,
          type: 'expense',
          paymentMethod: 'cash',
          total: paidVal,
          concept: payingItem.concept || 'Pago desde Calendario',
          provider: payingItem.providerName,
          isStockPurchase: payingItem.category === 'PROVEEDOR' || payingItem.category === 'PEDIDO_MERCADERIA' || payingItem.entryKind === 'MERCHANDISE_ORDER',
          status: 'completed',
          date: new Date().toISOString(),
          createdAt: serverTimestamp(),
          branchId: normalizedBranchId,
          employeeId: employee?.id || 'admin',
          employeeName: employee?.name || 'Dueño',
        });

        const summaryRef = doc(firestore, 'retailer_daily_summaries', `${targetOwnerId}_${todayStr}`);
        batch.set(
          summaryRef,
          {
            date: todayStr,
            retailerId: targetOwnerId,
            dailyExpenses: increment(paidVal),
            updatedAt: serverTimestamp(),
          },
          { merge: true }
        );
      }

      await batch.commit();

      toast({
        title: isPartial && rescheduleRemainder ? 'Pago parcial registrado' : 'Pago confirmado',
        description:
          payMethod === 'cash' && deductFromCash
            ? `${formatARS(paidVal)} descontados de la caja del día.`
            : `${formatARS(paidVal)} registrados como pagados.`,
      });
      setPayingItem(null);
    } catch (err: any) {
      console.error(err);
      toast({ title: 'Error al confirmar pago', description: err.message, variant: 'destructive' });
    } finally {
      setIsPaying(false);
    }
  };

  // Reschedule payment
  const openRescheduleModal = (item: ScheduledPayment) => {
    setReschedulingItem(item);
    setNewDueDateInput(item.dueDate || todayStr);
    setRescheduleUrgencyOverride(false);
  };

  const handleConfirmReschedule = async () => {
    if (!firestore || !reschedulingItem || !newDueDateInput) return;
    if (rescheduleLimitCheck?.isOver && !rescheduleUrgencyOverride) {
      toast({
        title: `Ese día supera el tope de ${formatARS(rescheduleLimitCheck.limit)}`,
        description: 'Elegí un día con cupo libre o tildá "Autorizar por urgencia".',
        variant: 'destructive',
      });
      return;
    }

    setIsRescheduling(true);
    try {
      const targetId =
        reschedulingItem.source === 'INVOICE'
          ? reschedulingItem.id.replace('inv_', '')
          : reschedulingItem.id;
      await updateDoc(doc(firestore, 'retailer_daily_operations', targetId), {
        dueDate: newDueDateInput,
        updatedAt: serverTimestamp(),
      });
      toast({
        title: 'Pago reprogramado',
        description: `Movido al ${format(parseISO(newDueDateInput), "EEEE d 'de' MMMM", { locale: es })}.`,
      });
      setSelectedDateStr(newDueDateInput);
      setReschedulingItem(null);
    } catch (err: any) {
      toast({ title: 'Error al reprogramar', description: err.message, variant: 'destructive' });
    } finally {
      setIsRescheduling(false);
    }
  };

  // Delete scheduled payment
  const handleDeletePayment = async (item: ScheduledPayment) => {
    if (!firestore || item.source === 'INVOICE') return;
    if (!confirm(`¿Eliminar el pago agendado de "${item.providerName}" por ${formatARS(item.amount)}?`)) return;
    try {
      await deleteDoc(doc(firestore, 'retailer_daily_operations', item.id));
      toast({ title: 'Pago eliminado del calendario' });
    } catch (err: any) {
      toast({ title: 'Error al eliminar', description: err.message, variant: 'destructive' });
    }
  };

  // Revert paid status back to pending
  const handleRevertToPending = async (item: ScheduledPayment) => {
    if (!firestore || item.source === 'INVOICE') return;
    try {
      await updateDoc(doc(firestore, 'retailer_daily_operations', item.id), {
        status: 'PENDING',
        paidAt: null,
        paidAmount: null,
        updatedAt: serverTimestamp(),
      });
      toast({ title: 'Pago devuelto a Pendiente' });
    } catch (err: any) {
      toast({ title: 'Error', description: err.message, variant: 'destructive' });
    }
  };

  const payAmountNumeric = parseMoneyInput(payAmountInput);
  const payRemainderPreview = payingItem ? Math.max(0, roundMoney(payingItem.amount - payAmountNumeric)) : 0;

  return (
    <RoleGuard moduleName="Calendario de Pagos">
      <div className="min-h-screen bg-slate-50 pb-24 font-sans text-slate-950">
        {/* TOP HEADER */}
        <header className="bg-white border-b border-slate-200/80 sticky top-0 z-30">
          <div className="max-w-6xl mx-auto px-4 h-16 md:h-20 flex items-center justify-between gap-3">
            <div className="flex items-center gap-3 min-w-0">
              <Link
                href="/redeconomix/dashboard-negocio"
                className="w-10 h-10 rounded-xl bg-slate-100 hover:bg-slate-200 flex items-center justify-center text-slate-700 transition-colors shrink-0"
              >
                <ArrowLeft className="w-5 h-5" />
              </Link>
              <div className="min-w-0">
                <h1 className="text-base md:text-lg font-extrabold tracking-tight text-slate-950 flex items-center gap-2 truncate">
                  <CalendarClock className="w-5 h-5 text-[#FF0000] shrink-0" />
                  <span className="truncate">Calendario de Pagos</span>
                </h1>
                <p className="text-xs font-medium text-slate-500 truncate">
                  Planificá proveedores y gastos sin factura respetando tu tope diario
                </p>
              </div>
            </div>

            <div className="flex items-center gap-2 shrink-0">
              <Button
                type="button"
                variant="outline"
                onClick={() => openLimitModal('GLOBAL')}
                className="h-10 md:h-11 px-3 rounded-xl border-slate-200 bg-white hover:bg-slate-50 text-slate-900 font-bold text-xs gap-1.5"
                title="Modificar tope diario de pagos"
              >
                <SlidersHorizontal className="w-3.5 h-3.5 text-slate-600" />
                <span className="hidden md:inline">Tope diario:</span>
                <span className="font-extrabold tabular-nums">{formatARS(dailyLimit)}</span>
              </Button>

              <Button
                onClick={() => openCreateModal()}
                className="bg-[#FF0000] hover:bg-red-700 text-white font-bold text-xs tracking-wide rounded-xl h-10 md:h-11 px-4 shadow-md shadow-red-600/20 gap-1.5"
              >
                <Plus className="w-4 h-4" />
                <span className="hidden sm:inline">Agendar pago</span>
                <span className="sm:hidden">Agendar</span>
              </Button>
            </div>
          </div>
        </header>

        <main className="max-w-6xl mx-auto px-4 py-6 space-y-5">
          {/* RESUMEN SUPERIOR: RESTO DEL MES + ACUMULADO PAGADO POR PROVEEDOR */}
          <section className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-stretch">
            {/* 1. A pagar en el resto del mes */}
            <div
              onClick={() => setListFilter('PENDING')}
              className="lg:col-span-5 bg-white rounded-2xl p-5 border border-slate-200/80 shadow-xs cursor-pointer hover:border-slate-300 transition-all flex flex-col justify-between"
            >
              <div>
                <div className="flex items-center justify-between mb-2">
                  <span className="text-xs font-bold text-slate-500">
                    {metrics.isViewingCurrentMonth
                      ? `A pagar en el resto de ${format(currentMonth, 'MMMM', { locale: es })}`
                      : `A pagar en ${format(currentMonth, 'MMMM yyyy', { locale: es })}`}
                  </span>
                  <CalendarIcon className="w-4 h-4 text-[#FF0000]" />
                </div>
                <p className="text-3xl font-extrabold text-slate-950 tabular-nums tracking-tight">
                  {formatARS(metrics.restOfMonthPendingTotal)}
                </p>
              </div>
              <p className="text-xs font-medium text-slate-500 mt-3 pt-2.5 border-t border-slate-100">
                {metrics.restOfMonthPendingCount}{' '}
                {metrics.restOfMonthPendingCount === 1 ? 'pago pendiente' : 'pagos pendientes'}
                {metrics.overdueCount > 0
                  ? ` · + ${metrics.overdueCount} atrasado(s) (${formatARS(metrics.overdueTotal)})`
                  : ' · Sin atrasos'}
              </p>
            </div>

            {/* 2. Acumulado pagado a la fecha por proveedor */}
            <div className="lg:col-span-7 bg-white rounded-2xl p-5 border border-slate-200/80 shadow-xs flex flex-col justify-between">
              <div className="flex items-start justify-between gap-3 mb-3">
                <div>
                  <span className="text-xs font-bold text-slate-500 block">
                    Acumulado pagado en {format(currentMonth, 'MMMM', { locale: es })} por proveedor
                  </span>
                  <p className="text-2xl md:text-3xl font-extrabold text-emerald-700 tabular-nums tracking-tight mt-1">
                    {formatARS(metrics.monthPaidTotal)}
                  </p>
                </div>
                <div className="text-right shrink-0">
                  <CheckCircle2 className="w-5 h-5 text-emerald-600 ml-auto" />
                  <span className="text-[11px] font-semibold text-slate-500 block mt-1">
                    {metrics.monthPaidCount} {metrics.monthPaidCount === 1 ? 'pago' : 'pagos'}
                  </span>
                </div>
              </div>

              {metrics.paidByProvider.length === 0 ? (
                <p className="text-xs font-medium text-slate-400 pt-2 border-t border-slate-100">
                  Todavía no hay pagos abonados en {format(currentMonth, 'MMMM', { locale: es })}.
                </p>
              ) : (
                <div className="pt-2.5 border-t border-slate-100 space-y-1.5 max-h-36 overflow-y-auto pr-1">
                  {metrics.paidByProvider.map((prov) => (
                    <div
                      key={prov.name}
                      className="flex items-center justify-between gap-2 text-xs py-1 px-2 rounded-lg hover:bg-slate-50"
                    >
                      <div className="flex items-center gap-2 min-w-0">
                        <span className="w-2 h-2 rounded-full bg-emerald-500 shrink-0" />
                        <span className="font-bold text-slate-900 truncate">{prov.name}</span>
                        <span className="text-[11px] text-slate-400 shrink-0">
                          ({prov.count} {prov.count === 1 ? 'pago' : 'pagos'})
                        </span>
                      </div>
                      <span className="font-extrabold text-emerald-700 tabular-nums shrink-0">
                        {formatARS(prov.total)}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </section>

          {/* ALERTA SI HAY VENCIDOS */}
          {metrics.overdueCount > 0 && (
            <div className="rounded-2xl p-4 bg-[#FF0000] text-white shadow-md shadow-red-600/20 flex items-center justify-between gap-3">
              <div className="flex items-start gap-3">
                <AlertTriangle className="w-5 h-5 text-white shrink-0 mt-0.5" />
                <div className="text-xs">
                  <p className="font-extrabold text-sm text-white leading-snug">
                    Tenés {metrics.overdueCount} pago(s) atrasado(s) por {formatARS(metrics.overdueTotal)}
                  </p>
                  <p className="mt-0.5 font-medium text-white/95">
                    Marcalos como pagados o reprogramalos para mantener tu flujo de caja al día.
                  </p>
                </div>
              </div>
              <Button
                size="sm"
                onClick={() => setListFilter('PENDING')}
                className="bg-white text-slate-950 hover:bg-slate-100 font-bold text-xs rounded-xl shrink-0 px-3.5"
              >
                Ver atrasados
              </Button>
            </div>
          )}

          {/* VIEW SWITCHER: CALENDARIO vs LISTA */}
          <div className="flex items-center justify-between gap-3 flex-wrap">
            <div className="inline-flex items-center p-1 bg-white border border-slate-200 rounded-2xl shadow-xs">
              <button
                type="button"
                onClick={() => setViewMode('CALENDAR')}
                className={cn(
                  'h-9 px-3.5 rounded-xl text-xs font-bold flex items-center gap-1.5 transition-all',
                  viewMode === 'CALENDAR'
                    ? 'bg-slate-950 text-white shadow-xs'
                    : 'text-slate-600 hover:text-slate-950'
                )}
              >
                <LayoutGrid className="w-3.5 h-3.5" /> Calendario
              </button>
              <button
                type="button"
                onClick={() => setViewMode('LIST')}
                className={cn(
                  'h-9 px-3.5 rounded-xl text-xs font-bold flex items-center gap-1.5 transition-all',
                  viewMode === 'LIST'
                    ? 'bg-slate-950 text-white shadow-xs'
                    : 'text-slate-600 hover:text-slate-950'
                )}
              >
                <List className="w-3.5 h-3.5" /> Lista por día
              </button>
            </div>

            <div className="flex items-center gap-2">
              <Button
                size="sm"
                variant="outline"
                onClick={() => openCreateModal(selectedDateStr, 'MERCHANDISE_ORDER')}
                className="bg-white hover:bg-slate-50 border-slate-300 text-slate-950 rounded-xl h-9 px-3 text-xs font-bold gap-1.5"
              >
                <Truck className="w-3.5 h-3.5 text-[#FF0000]" /> Agendar pedido
              </Button>
              <Button
                size="sm"
                onClick={() => openCreateModal(selectedDateStr, 'PAYMENT')}
                className="bg-[#FF0000] hover:bg-red-700 text-white rounded-xl h-9 px-3.5 text-xs font-bold gap-1.5"
              >
                <Plus className="w-3.5 h-3.5" /> Agendar pago
              </Button>
            </div>
          </div>

          {viewMode === 'LIST' ? (
            /* VISTA LISTA CRONOLÓGICA POR DÍA */
            <div className="space-y-4">
              {(() => {
                const groupedDates = Array.from(paymentsByDate.entries())
                  .filter(([, items]) => items.some((i) => i.status === 'PENDING'))
                  .sort(([a], [b]) => a.localeCompare(b));

                if (isLoadingScheduled) {
                  return (
                    <div className="bg-white rounded-3xl border border-slate-200 p-10 flex flex-col items-center justify-center text-slate-400 gap-2">
                      <Loader2 className="w-6 h-6 animate-spin text-[#FF0000]" />
                      <span className="text-xs font-bold">Cargando lista de pagos...</span>
                    </div>
                  );
                }

                if (groupedDates.length === 0) {
                  return (
                    <div className="bg-white rounded-2xl border border-slate-200 px-4 py-3.5 flex items-center justify-between gap-3">
                      <span className="text-xs font-semibold text-slate-600">
                        No tenés pagos pendientes agendados.
                      </span>
                      <Button
                        size="sm"
                        onClick={() => openCreateModal(todayStr)}
                        className="bg-[#FF0000] hover:bg-red-700 text-white rounded-xl h-8 px-3 text-xs font-bold gap-1 shrink-0"
                      >
                        <Plus className="w-3.5 h-3.5" /> Agendar pago
                      </Button>
                    </div>
                  );
                }

                return groupedDates.map(([dateKey, dayItems]) => {
                  const pendingItems = dayItems.filter((i) => i.status === 'PENDING');
                  const daySum = roundMoney(pendingItems.reduce((acc, i) => acc + i.amount, 0));
                  const { limit: dayLimit, isCustomDay } = getLimitForDate(dateKey);
                  const isOverLimit = daySum > dayLimit;
                  const isOverdue = dateKey < todayStr;
                  const isTodayKey = dateKey === todayStr;

                  return (
                    <div key={dateKey} className="bg-white rounded-2xl border border-slate-200 overflow-hidden shadow-xs">
                      {/* Cabecera roja del día con deuda */}
                      <div className="px-4 py-3 bg-[#FF0000] text-white flex items-center justify-between gap-3 flex-wrap">
                        <div className="flex items-center gap-2.5 min-w-0">
                          <CalendarIcon className="w-4 h-4 text-white shrink-0" />
                          <div className="min-w-0">
                            <p className="text-sm font-extrabold capitalize truncate text-white">
                              {format(parseISO(dateKey), "EEEE d 'de' MMMM", { locale: es })}
                              {isTodayKey ? ' · HOY' : isOverdue ? ' · ATRASADO' : ''}
                            </p>
                            <p className="text-[11px] font-medium text-white/95">
                              {pendingItems.length} {pendingItems.length === 1 ? 'pago pendiente' : 'pagos pendientes'}
                              {isOverLimit
                                ? ` · Supera tope (${formatARS(dayLimit)}) en +${formatARS(daySum - dayLimit)}`
                                : ` · Dentro del tope (${formatARS(dayLimit)}${isCustomDay ? ' urgencia' : ''})`}
                            </p>
                          </div>
                        </div>

                        <div className="flex items-center gap-2 shrink-0">
                          <span className="text-base font-extrabold tabular-nums text-white">
                            {formatARS(daySum)}
                          </span>
                          {isOverLimit && (
                            <button
                              type="button"
                              onClick={() => openLimitModal('DAY', dateKey)}
                              className="px-2.5 py-1 rounded-lg bg-white text-slate-950 font-bold text-[11px] hover:bg-slate-100"
                            >
                              Ampliar tope
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => openCreateModal(dateKey)}
                            className="p-1.5 rounded-lg bg-white/15 hover:bg-white/25 text-white"
                            title="Agregar otro pago este día"
                          >
                            <Plus className="w-4 h-4" />
                          </button>
                        </div>
                      </div>

                      {/* Filas de pagos de ese día */}
                      <div className="divide-y divide-slate-100">
                        {pendingItems.map((item) => {
                          const isOrder = item.entryKind === 'MERCHANDISE_ORDER' || item.category === 'PEDIDO_MERCADERIA';
                          return (
                          <div key={item.id} className="px-4 py-3 flex items-center justify-between gap-3 flex-wrap">
                            <div className="min-w-0 flex-1">
                              <div className="flex items-center gap-1.5 flex-wrap">
                                <span className="text-sm font-bold text-slate-950">
                                  {isOrder ? `Llega pedido de ${item.providerName}` : item.providerName}
                                </span>
                                {isOrder && (
                                  <Badge variant="outline" className="text-[10px] font-bold border-slate-900 bg-slate-950 text-white py-0">
                                    <Truck className="w-2.5 h-2.5 mr-1" /> Pedido
                                  </Badge>
                                )}
                                {item.source === 'INVOICE' && (
                                  <Badge variant="outline" className="text-[10px] font-semibold border-slate-300 text-slate-700 py-0">
                                    <FileText className="w-2.5 h-2.5 mr-1" /> Factura
                                  </Badge>
                                )}
                                {item.isUrgentOverride && (
                                  <Badge variant="outline" className="text-[10px] font-bold border-red-300 text-[#FF0000] py-0">
                                    Urgencia
                                  </Badge>
                                )}
                                {item.isEstimated && (
                                  <span className="text-[11px] font-medium text-slate-500">(Contemplar aprox.)</span>
                                )}
                              </div>
                              <p className="text-xs text-slate-600 truncate">{item.concept || CATEGORY_LABELS[item.category]}</p>
                            </div>

                            <div className="flex items-center gap-2 shrink-0">
                              <span className="text-sm md:text-base font-extrabold text-slate-950 tabular-nums mr-1">
                                {formatARS(item.amount)}
                              </span>
                              <Button
                                size="sm"
                                onClick={() => openPayModal(item)}
                                className="h-8 px-3 rounded-xl bg-[#FF0000] hover:bg-red-700 text-white font-bold text-xs gap-1"
                              >
                                <CheckCircle2 className="w-3.5 h-3.5" /> Pagar
                              </Button>
                              <Button
                                size="sm"
                                variant="outline"
                                onClick={() => openRescheduleModal(item)}
                                className="h-8 px-2.5 rounded-xl border-slate-200 text-slate-800 font-semibold text-xs"
                              >
                                Mover
                              </Button>
                              {item.source !== 'INVOICE' && (
                                <>
                                  <Button
                                    size="icon"
                                    variant="ghost"
                                    onClick={() => openEditModal(item)}
                                    className="h-8 w-8 rounded-lg text-slate-500 hover:text-slate-950"
                                  >
                                    <Edit2 className="w-3.5 h-3.5" />
                                  </Button>
                                  <Button
                                    size="icon"
                                    variant="ghost"
                                    onClick={() => handleDeletePayment(item)}
                                    className="h-8 w-8 rounded-lg text-slate-400 hover:text-red-600"
                                  >
                                    <Trash2 className="w-3.5 h-3.5" />
                                  </Button>
                                </>
                              )}
                            </div>
                          </div>
                          );
                        })}
                      </div>
                    </div>
                  );
                });
              })()}
            </div>
          ) : (
          /* MAIN 2-COLUMN LAYOUT: CALENDAR + AGENDA */
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
            {/* LEFT: MONTHLY CALENDAR */}
            <div className="lg:col-span-7 bg-white rounded-3xl border border-slate-200/80 shadow-xs p-4 md:p-6">
              {/* Month Controls */}
              <div className="flex items-center justify-between mb-5">
                <div>
                  <h2 className="text-lg font-extrabold tracking-tight text-slate-950 capitalize">
                    {format(currentMonth, 'MMMM yyyy', { locale: es })}
                  </h2>
                  <p className="text-xs font-medium text-slate-500">
                    Los días en <span className="font-bold text-[#FF0000]">rojo</span> tienen deudas/pagos pendientes
                  </p>
                </div>
                <div className="flex items-center gap-1.5">
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => {
                      setCurrentMonth(startOfMonth(today));
                      setSelectedDateStr(todayStr);
                      setListFilter('DAY');
                    }}
                    className="h-9 px-3 rounded-xl text-xs font-bold border-slate-200 text-slate-800"
                  >
                    Hoy
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    size="icon"
                    onClick={() => setCurrentMonth((m) => subMonths(m, 1))}
                    className="h-9 w-9 rounded-xl border-slate-200 text-slate-800"
                  >
                    <ChevronLeft className="w-4 h-4" />
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    size="icon"
                    onClick={() => setCurrentMonth((m) => addMonths(m, 1))}
                    className="h-9 w-9 rounded-xl border-slate-200 text-slate-800"
                  >
                    <ChevronRight className="w-4 h-4" />
                  </Button>
                </div>
              </div>

              {/* Weekday Headers */}
              <div className="grid grid-cols-7 gap-1.5 mb-2">
                {WEEK_DAYS.map((wd) => (
                  <div
                    key={wd}
                    className="text-center text-[11px] font-bold text-slate-400 py-1"
                  >
                    {wd}
                  </div>
                ))}
              </div>

              {/* Calendar Grid */}
              <div className="grid grid-cols-7 gap-1.5">
                {calendarDays.map((day) => {
                  const dateKey = format(day, 'yyyy-MM-dd');
                  const inMonth = isSameMonth(day, currentMonth);
                  const isToday = isSameDay(day, today);
                  const isSelected = dateKey === selectedDateStr && listFilter === 'DAY';
                  const items = paymentsByDate.get(dateKey) || [];
                  const pendingItems = items.filter((i) => i.status === 'PENDING');
                  const paidItems = items.filter((i) => i.status === 'PAID');
                  const pendingSum = roundMoney(pendingItems.reduce((acc, i) => acc + i.amount, 0));
                  const paidSum = roundMoney(paidItems.reduce((acc, i) => acc + roundMoney(i.paidAmount ?? i.amount), 0));
                  const hasDebt = pendingItems.length > 0;
                  const isAllPaid = !hasDebt && paidItems.length > 0;
                  const { limit: dayLimit } = getLimitForDate(dateKey);
                  const isOverLimitDay = pendingSum > dayLimit;

                  return (
                    <button
                      key={dateKey}
                      type="button"
                      title={
                        hasDebt
                          ? `Pendiente: ${formatARS(pendingSum)}`
                          : isAllPaid
                            ? `Total abonado: ${formatARS(paidSum)}`
                            : undefined
                      }
                      onClick={() => {
                        setSelectedDateStr(dateKey);
                        setListFilter('DAY');
                      }}
                      className={cn(
                        'relative min-h-[68px] md:min-h-[80px] rounded-2xl p-2 flex flex-col items-start justify-between border text-left transition-all',
                        !inMonth && !hasDebt && !isAllPaid && 'opacity-35 bg-slate-50/60 border-transparent',
                        !inMonth && hasDebt && 'opacity-75 bg-[#FF0000] border-[#FF0000] text-white',
                        !inMonth && isAllPaid && 'opacity-75 bg-emerald-50 border-emerald-200',
                        inMonth && hasDebt && 'bg-[#FF0000] border-[#FF0000] text-white shadow-sm shadow-red-600/20 hover:bg-red-700',
                        inMonth && isAllPaid && !isSelected && 'bg-emerald-50/80 border-emerald-300 hover:border-emerald-400',
                        inMonth && isAllPaid && isSelected && 'bg-emerald-600 border-emerald-600 text-white shadow-sm ring-2 ring-slate-950 ring-offset-2',
                        inMonth && !hasDebt && !isAllPaid && !isSelected && 'bg-white border-slate-100 hover:border-slate-300',
                        inMonth && !hasDebt && !isAllPaid && isSelected && 'bg-slate-950 border-slate-950 text-white shadow-sm',
                        isToday && !isSelected && !hasDebt && !isAllPaid && 'border-slate-950 border-2',
                        isToday && !isSelected && isAllPaid && 'border-emerald-600 border-2',
                        isSelected && hasDebt && 'ring-2 ring-slate-950 ring-offset-2'
                      )}
                    >
                      <div className="w-full flex items-center justify-between">
                        <span
                          className={cn(
                            'text-xs font-bold tabular-nums',
                            hasDebt || isSelected
                              ? 'text-white'
                              : isAllPaid
                                ? 'text-emerald-900'
                                : isToday
                                  ? 'text-slate-950'
                                  : 'text-slate-700'
                          )}
                        >
                          {format(day, 'd')}
                        </span>
                        {isToday && (
                          <span
                            className={cn(
                              'text-[8px] font-black uppercase px-1 rounded',
                              hasDebt || isSelected
                                ? 'bg-white/25 text-white'
                                : isAllPaid
                                  ? 'bg-emerald-600 text-white'
                                  : 'bg-slate-950 text-white'
                            )}
                          >
                            Hoy
                          </span>
                        )}
                      </div>

                      <div className="w-full mt-1">
                        {hasDebt ? (
                          <>
                            <div className="text-[11px] font-extrabold tabular-nums truncate leading-tight text-white">
                              {formatCompactARS(pendingSum)}
                            </div>
                            <div className="text-[9px] font-semibold truncate text-white/90">
                              {isOverLimitDay
                                ? 'Sobre tope'
                                : `${pendingItems.length} ${pendingItems.length === 1 ? 'deuda' : 'deudas'}`}
                            </div>
                          </>
                        ) : isAllPaid ? (
                          <>
                            <div
                              className={cn(
                                'text-[11px] font-extrabold tabular-nums truncate leading-tight',
                                isSelected ? 'text-white' : 'text-emerald-700'
                              )}
                            >
                              <span className="sm:hidden">{formatCompactARS(paidSum)}</span>
                              <span className="hidden sm:inline">{formatARS(paidSum)}</span>
                            </div>
                            <div
                              className={cn(
                                'text-[9px] font-bold flex items-center gap-0.5 truncate',
                                isSelected ? 'text-white/90' : 'text-emerald-600'
                              )}
                            >
                              <Check className="w-2.5 h-2.5 shrink-0" />
                              <span>Pagado</span>
                            </div>
                          </>
                        ) : null}
                      </div>
                    </button>
                  );
                })}
              </div>

              {/* Legend */}
              <div className="mt-4 pt-3 border-t border-slate-100 flex flex-wrap items-center gap-4 text-xs font-medium text-slate-600">
                <div className="flex items-center gap-1.5">
                  <span className="w-3 h-3 rounded bg-[#FF0000]" />
                  <span>Día con deudas / pagos</span>
                </div>
                <div className="flex items-center gap-1.5">
                  <span className="w-3 h-3 rounded bg-slate-950" />
                  <span>Día libre seleccionado</span>
                </div>
                <div className="flex items-center gap-1.5">
                  <span className="w-3 h-3 rounded bg-emerald-500" />
                  <span>Todo pagado</span>
                </div>
              </div>
            </div>

            {/* RIGHT: DAY AGENDA / PENDING LIST */}
            <div className="lg:col-span-5 bg-white rounded-3xl border border-slate-200/80 shadow-xs p-4 md:p-5 space-y-3.5">
              {/* Filter Tabs */}
              <div className="grid grid-cols-3 gap-1.5 p-1 bg-slate-100 rounded-2xl">
                <button
                  type="button"
                  onClick={() => setListFilter('DAY')}
                  className={cn(
                    'h-9 rounded-xl text-xs font-bold transition-all',
                    listFilter === 'DAY' ? 'bg-slate-950 text-white shadow-xs' : 'text-slate-600 hover:text-slate-950'
                  )}
                >
                  Día elegido
                </button>
                <button
                  type="button"
                  onClick={() => setListFilter('PENDING')}
                  className={cn(
                    'h-9 rounded-xl text-xs font-bold transition-all',
                    listFilter === 'PENDING'
                      ? 'bg-[#FF0000] text-white shadow-xs'
                      : 'text-slate-600 hover:text-slate-950'
                  )}
                >
                  Pendientes ({allPayments.filter((p) => p.status === 'PENDING').length})
                </button>
                <button
                  type="button"
                  onClick={() => setListFilter('PAID')}
                  className={cn(
                    'h-9 rounded-xl text-xs font-bold transition-all',
                    listFilter === 'PAID' ? 'bg-slate-950 text-white shadow-xs' : 'text-slate-600 hover:text-slate-950'
                  )}
                >
                  Pagados
                </button>
              </div>

              {/* Header + Daily Budget Meter for selected day */}
              {listFilter === 'DAY' && (
                <div className="space-y-2.5 pb-3 border-b border-slate-100">
                  <div className="flex items-center justify-between gap-2">
                    <div>
                      <h3 className="text-sm font-extrabold text-slate-950 capitalize">
                        {format(parseISO(selectedDateStr), "EEEE d 'de' MMMM", { locale: es })}
                      </h3>
                      <p className="text-xs font-medium text-slate-500">
                        {selectedDayBudget.used > 0
                          ? `Programado: ${formatARS(selectedDayBudget.used)} de ${formatARS(selectedDayBudget.limit)}`
                          : `Cupo libre: ${formatARS(selectedDayBudget.limit)}`}
                      </p>
                      {selectedDayBudget.paidTotal > 0 && (
                        <p className="text-xs font-bold text-emerald-700 mt-0.5">
                          Total abonado este día: {formatARS(selectedDayBudget.paidTotal)}
                        </p>
                      )}
                    </div>
                    <Button
                      size="sm"
                      onClick={() => openCreateModal(selectedDateStr)}
                      className="bg-[#FF0000] hover:bg-red-700 text-white rounded-xl h-9 px-3 text-xs font-bold gap-1"
                    >
                      <Plus className="w-3.5 h-3.5" /> Agendar
                    </Button>
                  </div>

                  {/* Barra de cupo diario */}
                  <div className="space-y-1">
                    <div className="h-2 w-full bg-slate-100 rounded-full overflow-hidden">
                      <div
                        className={cn(
                          'h-full rounded-full transition-all duration-300',
                          selectedDayBudget.isOverLimit ? 'bg-[#FF0000]' : 'bg-slate-950'
                        )}
                        style={{ width: `${selectedDayBudget.percent}%` }}
                      />
                    </div>
                    <div className="flex items-center justify-between text-[11px]">
                      <span
                        className={cn(
                          'font-bold',
                          selectedDayBudget.isOverLimit ? 'text-[#FF0000]' : 'text-slate-600'
                        )}
                      >
                        {selectedDayBudget.isOverLimit
                          ? `Excedido en ${formatARS(selectedDayBudget.excess)}`
                          : `Restan ${formatARS(selectedDayBudget.remaining)} del tope`}
                      </span>
                      <button
                        type="button"
                        onClick={() => openLimitModal('DAY', selectedDateStr)}
                        className="font-bold text-slate-700 hover:text-slate-950 underline"
                      >
                        {selectedDayBudget.isCustomDay ? 'Tope urgencia activo' : 'Ampliar por urgencia'}
                      </button>
                    </div>
                  </div>

                  {/* Aviso Rojo Sólido si este día supera el tope */}
                  {selectedDayBudget.isOverLimit && (
                    <div className="rounded-2xl p-3 bg-[#FF0000] text-white flex items-start justify-between gap-2.5">
                      <div className="flex items-start gap-2.5">
                        <ShieldAlert className="w-4 h-4 text-white shrink-0 mt-0.5" />
                        <div className="text-xs leading-snug">
                          <p className="font-extrabold text-white">
                            Tope diario superado (+{formatARS(selectedDayBudget.excess)})
                          </p>
                          <p className="text-white/95 mt-0.5">
                            Mové un pago a otro día libre o ampliá el tope solo para este día por urgencia.
                          </p>
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => openLimitModal('DAY', selectedDateStr)}
                        className="px-2.5 py-1.5 rounded-xl bg-white text-slate-950 font-bold text-[11px] shrink-0 hover:bg-slate-100"
                      >
                        Ampliar
                      </button>
                    </div>
                  )}
                </div>
              )}

              {/* Payment Cards */}
              {isLoadingScheduled ? (
                <div className="py-8 flex flex-col items-center justify-center text-slate-400 gap-2">
                  <Loader2 className="w-5 h-5 animate-spin text-[#FF0000]" />
                  <span className="text-xs font-bold">Cargando...</span>
                </div>
              ) : visiblePayments.length === 0 ? (
                <div className="flex items-center justify-between gap-3 py-2">
                  <span className="text-xs font-medium text-slate-500">
                    {listFilter === 'DAY'
                      ? 'Sin pagos agendados este día.'
                      : listFilter === 'PENDING'
                        ? 'Sin pagos pendientes.'
                        : 'Sin pagos completados todavía.'}
                  </span>
                  {listFilter !== 'PAID' && listFilter !== 'DAY' && (
                    <Button
                      size="sm"
                      onClick={() => openCreateModal(todayStr)}
                      className="bg-[#FF0000] hover:bg-red-700 text-white rounded-xl h-8 px-3 font-bold text-xs shrink-0 gap-1"
                    >
                      <Plus className="w-3.5 h-3.5" /> Agendar pago
                    </Button>
                  )}
                </div>
              ) : (
                <div className="space-y-3 max-h-[540px] overflow-y-auto pr-1">
                  {visiblePayments.map((item) => {
                    const isOverdue = item.status === 'PENDING' && item.dueDate < todayStr;
                    const isTodayItem = item.dueDate === todayStr;
                    const isOrder = item.entryKind === 'MERCHANDISE_ORDER' || item.category === 'PEDIDO_MERCADERIA';

                    return (
                      <div
                        key={item.id}
                        className={cn(
                          'rounded-2xl p-3.5 border transition-all space-y-2.5',
                          item.status === 'PAID'
                            ? 'bg-slate-50 border-slate-200/70 opacity-85'
                            : isOverdue
                              ? 'bg-white border-red-300'
                              : 'bg-white border-slate-200 hover:border-slate-300'
                        )}
                      >
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0">
                            <div className="flex items-center gap-1.5 flex-wrap">
                              <span className="text-sm font-bold text-slate-950 truncate">
                                {isOrder ? `Llega pedido de ${item.providerName}` : item.providerName}
                              </span>
                              {isOrder && (
                                <Badge variant="outline" className="text-[10px] font-bold border-slate-900 bg-slate-950 text-white py-0">
                                  <Truck className="w-2.5 h-2.5 mr-1" /> Pedido
                                </Badge>
                              )}
                              {item.source === 'INVOICE' && (
                                <Badge variant="outline" className="text-[10px] font-semibold border-slate-300 text-slate-700 py-0">
                                  <FileText className="w-2.5 h-2.5 mr-1" /> Factura
                                </Badge>
                              )}
                              {item.isUrgentOverride && item.status === 'PENDING' && (
                                <Badge variant="outline" className="text-[10px] font-bold border-red-300 text-[#FF0000] py-0">
                                  Urgencia
                                </Badge>
                              )}
                              {item.isEstimated && item.status === 'PENDING' && (
                                <span className="text-[11px] font-medium text-slate-500">
                                  {isOrder ? '(Contemplar aprox.)' : '(Estimado)'}
                                </span>
                              )}
                            </div>
                            <p className="text-xs font-medium text-slate-600 truncate mt-0.5">
                              {item.concept || CATEGORY_LABELS[item.category]}
                            </p>
                            {listFilter !== 'DAY' && (
                              <p
                                className={cn(
                                  'text-xs font-semibold mt-1 flex items-center gap-1',
                                  isOverdue ? 'text-[#FF0000]' : 'text-slate-500'
                                )}
                              >
                                <Clock className="w-3 h-3" />
                                {isOverdue
                                  ? `Vencido · ${format(parseISO(item.dueDate), "d 'de' MMM", { locale: es })}`
                                  : isTodayItem
                                    ? 'Vence hoy'
                                    : format(parseISO(item.dueDate), "EEE d 'de' MMM", { locale: es })}
                              </p>
                            )}
                            {item.notes && (
                              <p className="text-xs text-slate-500 italic mt-1 line-clamp-2">
                                {item.notes}
                              </p>
                            )}
                          </div>

                          <div className="text-right shrink-0">
                            <p className="text-base font-extrabold text-slate-950 tabular-nums tracking-tight">
                              {formatARS(item.status === 'PAID' ? (item.paidAmount ?? item.amount) : item.amount)}
                            </p>
                            {item.status === 'PAID' ? (
                              <span className="inline-flex items-center gap-1 text-[11px] font-bold text-emerald-700">
                                <CheckCircle2 className="w-3 h-3" /> Pagado
                              </span>
                            ) : isOverdue ? (
                              <span className="text-[11px] font-bold text-[#FF0000]">Atrasado</span>
                            ) : (
                              <span className="text-[11px] font-medium text-slate-500">Pendiente</span>
                            )}
                          </div>
                        </div>

                        {/* Action Bar */}
                        {item.status === 'PENDING' ? (
                          <div className="pt-2 border-t border-slate-100 flex items-center justify-between gap-2">
                            <div className="flex items-center gap-1.5">
                              <Button
                                size="sm"
                                onClick={() => openPayModal(item)}
                                className="h-8 px-3 rounded-xl bg-[#FF0000] hover:bg-red-700 text-white font-bold text-xs gap-1"
                              >
                                <CheckCircle2 className="w-3.5 h-3.5" /> Pagar
                              </Button>
                              <Button
                                size="sm"
                                variant="outline"
                                onClick={() => openRescheduleModal(item)}
                                className="h-8 px-2.5 rounded-xl border-slate-200 text-slate-800 font-semibold text-xs gap-1"
                              >
                                <CalendarClock className="w-3.5 h-3.5" /> Mover fecha
                              </Button>
                            </div>

                            {item.source !== 'INVOICE' && (
                              <div className="flex items-center gap-1">
                                <Button
                                  size="icon"
                                  variant="ghost"
                                  onClick={() => openEditModal(item)}
                                  className="h-8 w-8 rounded-lg text-slate-500 hover:text-slate-950"
                                  title="Editar"
                                >
                                  <Edit2 className="w-3.5 h-3.5" />
                                </Button>
                                <Button
                                  size="icon"
                                  variant="ghost"
                                  onClick={() => handleDeletePayment(item)}
                                  className="h-8 w-8 rounded-lg text-slate-400 hover:text-red-600"
                                  title="Eliminar"
                                >
                                  <Trash2 className="w-3.5 h-3.5" />
                                </Button>
                              </div>
                            )}
                          </div>
                        ) : (
                          <div className="pt-2 border-t border-slate-200/60 flex items-center justify-between text-xs text-slate-500">
                            <span>
                              {item.paymentMethod === 'transfer' ? 'Transferencia' : 'Efectivo'}
                              {item.deductedFromCash ? ' · Descontado de caja' : ''}
                            </span>
                            {item.source !== 'INVOICE' && (
                              <button
                                type="button"
                                onClick={() => handleRevertToPending(item)}
                                className="text-xs font-semibold text-slate-600 hover:text-slate-950 underline"
                              >
                                Volver a pendiente
                              </button>
                            )}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </div>
          )}
        </main>

        {/* MODAL: CONFIGURAR TOPE DIARIO / URGENCIA */}
        <Dialog open={isLimitModalOpen} onOpenChange={setIsLimitModalOpen}>
          <DialogContent className="max-w-sm rounded-3xl p-6 bg-white border border-slate-200 shadow-2xl">
            <DialogHeader className="text-left space-y-1">
              <DialogTitle className="text-base font-extrabold tracking-tight text-slate-950">
                {limitScope === 'GLOBAL' ? 'Tope máximo diario de pagos' : 'Ampliar tope por urgencia'}
              </DialogTitle>
              <DialogDescription className="text-xs text-slate-500">
                {limitScope === 'GLOBAL'
                  ? 'Te avisaremos cada vez que los pagos de un mismo día superen este límite.'
                  : `Este cambio aplica solo al ${format(parseISO(limitTargetDate), "EEEE d 'de' MMMM", { locale: es })} sin modificar tu tope normal de ${formatARS(dailyLimit)}.`}
              </DialogDescription>
            </DialogHeader>

            <form onSubmit={handleSaveLimit} className="space-y-4 mt-2">
              <div className="space-y-1.5">
                <Label className="text-xs font-bold text-slate-800 block">
                  {limitScope === 'GLOBAL' ? 'Monto máximo por día' : 'Tope de urgencia para este día'}
                </Label>
                <div className="relative">
                  <span className="absolute left-3.5 top-1/2 -translate-y-1/2 text-base font-extrabold text-slate-400 pointer-events-none">
                    $
                  </span>
                  <Input
                    type="text"
                    inputMode="decimal"
                    value={limitInput}
                    onChange={(e) => setLimitInput(sanitizeMoneyInput(e.target.value))}
                    placeholder="50.000"
                    className="h-12 pl-8 rounded-xl bg-slate-50 border-slate-200 text-xl font-extrabold text-slate-950 tabular-nums focus-visible:ring-2 focus-visible:ring-slate-900/15 focus-visible:border-slate-900"
                    required
                  />
                </div>
              </div>

              {limitScope === 'DAY' && Boolean(dailyOverrides[limitTargetDate]) && (
                <button
                  type="button"
                  onClick={() => handleResetDayOverride(limitTargetDate)}
                  className="text-xs font-bold text-slate-600 hover:text-slate-950 underline"
                >
                  Restaurar tope normal ({formatARS(dailyLimit)})
                </button>
              )}

              <DialogFooter className="pt-3 border-t border-slate-100 gap-2">
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => setIsLimitModalOpen(false)}
                  className="h-10 rounded-xl font-bold text-xs border-slate-200 text-slate-700"
                >
                  Cancelar
                </Button>
                <Button
                  type="submit"
                  disabled={isSavingLimit}
                  className="h-10 px-5 rounded-xl bg-[#FF0000] hover:bg-red-700 text-white font-bold text-xs"
                >
                  {isSavingLimit ? <Loader2 className="w-4 h-4 animate-spin" /> : 'Guardar tope'}
                </Button>
              </DialogFooter>
            </form>
          </DialogContent>
        </Dialog>

        {/* MODAL: AGENDAR / EDITAR PAGO O PEDIDO */}
        <Dialog open={isFormOpen} onOpenChange={setIsFormOpen}>
          <DialogContent className="max-w-md rounded-3xl p-6 bg-white border border-slate-200 shadow-2xl max-h-[92vh] overflow-y-auto">
            <DialogHeader className="text-left space-y-1">
              <DialogTitle className="text-lg font-extrabold tracking-tight text-slate-950">
                {editingItem
                  ? entryKind === 'MERCHANDISE_ORDER'
                    ? 'Editar pedido agendado'
                    : 'Editar pago agendado'
                  : entryKind === 'MERCHANDISE_ORDER'
                    ? 'Agendar llegada de pedido'
                    : 'Agendar pago (sin factura)'}
              </DialogTitle>
              <DialogDescription className="text-xs text-slate-500">
                Tope diario configurado: <span className="font-bold text-slate-900">{formatARS(formLimitCheck.limit)}</span>
              </DialogDescription>
            </DialogHeader>

            <form onSubmit={handleSavePayment} className="space-y-4 mt-2">
              {/* Selector de tipo: Pago / Gasto vs Pedido de Mercadería */}
              <div className="grid grid-cols-2 gap-1.5 p-1 bg-slate-100 rounded-2xl">
                <button
                  type="button"
                  onClick={() => {
                    setEntryKind('PAYMENT');
                    if (category === 'PEDIDO_MERCADERIA') setCategory('PROVEEDOR');
                  }}
                  className={cn(
                    'h-9 rounded-xl text-xs font-bold flex items-center justify-center gap-1.5 transition-all',
                    entryKind === 'PAYMENT'
                      ? 'bg-slate-950 text-white shadow-xs'
                      : 'text-slate-600 hover:text-slate-950'
                  )}
                >
                  <Banknote className="w-3.5 h-3.5" /> Pago / Gasto
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setEntryKind('MERCHANDISE_ORDER');
                    setCategory('PEDIDO_MERCADERIA');
                  }}
                  className={cn(
                    'h-9 rounded-xl text-xs font-bold flex items-center justify-center gap-1.5 transition-all',
                    entryKind === 'MERCHANDISE_ORDER'
                      ? 'bg-[#FF0000] text-white shadow-xs'
                      : 'text-slate-600 hover:text-slate-950'
                  )}
                >
                  <Truck className="w-3.5 h-3.5" /> Pedido mercadería
                </button>
              </div>

              <div className="space-y-1.5">
                <Label className="text-xs font-bold text-slate-800 block">
                  {entryKind === 'MERCHANDISE_ORDER' ? 'Proveedor del pedido *' : 'Proveedor o destinatario *'}
                </Label>
                <Input
                  list="saved-providers-list"
                  value={providerName}
                  onChange={(e) => setProviderName(e.target.value)}
                  placeholder={
                    entryKind === 'MERCHANDISE_ORDER'
                      ? 'Ej: Distribuidora Coca-Cola, Mayorista El Indio...'
                      : 'Ej: Preventista Coca-Cola, Panadero, Alquiler...'
                  }
                  className={INPUT_CLASS}
                  required
                />
                <datalist id="saved-providers-list">
                  {(suppliers || []).map((s: any) => (
                    <option key={s.id} value={s.name} />
                  ))}
                </datalist>
              </div>

              <div className="grid grid-cols-2 gap-3 items-end">
                <div className="space-y-1.5">
                  <Label className="text-xs font-bold text-slate-800 h-4 flex items-center">
                    {entryKind === 'MERCHANDISE_ORDER' ? 'Monto a contemplar *' : 'Monto *'}
                  </Label>
                  <div className="relative">
                    <span className="absolute left-3.5 top-1/2 -translate-y-1/2 text-sm font-bold text-slate-500 pointer-events-none">
                      $
                    </span>
                    <Input
                      type="text"
                      inputMode="decimal"
                      value={amountInput}
                      onChange={(e) => {
                        setAmountInput(sanitizeMoneyInput(e.target.value));
                        setAllowUrgencyOverride(false);
                      }}
                      placeholder="45.000"
                      className={cn(INPUT_CLASS, 'pl-7 font-bold tabular-nums')}
                      required
                    />
                  </div>
                </div>

                <div className="space-y-1.5">
                  <Label className="text-xs font-bold text-slate-800 h-4 flex items-center">
                    {entryKind === 'MERCHANDISE_ORDER' ? 'Día que llega *' : 'Fecha de pago *'}
                  </Label>
                  <Input
                    type="date"
                    value={dueDateInput}
                    onChange={(e) => {
                      setDueDateInput(e.target.value);
                      setAllowUrgencyOverride(false);
                    }}
                    className={INPUT_CLASS}
                    required
                  />
                </div>
              </div>

              {/* Resumen claro para Pedidos de Mercadería */}
              {entryKind === 'MERCHANDISE_ORDER' && providerName.trim() && parseMoneyInput(amountInput) > 0 && dueDateInput && (
                <div className="rounded-xl px-3.5 py-2.5 bg-slate-950 text-white text-xs font-medium flex items-center gap-2.5">
                  <Truck className="w-4 h-4 text-white shrink-0" />
                  <span>
                    El <b className="capitalize">{format(parseISO(dueDateInput), "EEE d 'de' MMM", { locale: es })}</b> llega pedido de <b>{providerName.trim()}</b> · contemplar <b>{formatARS(parseMoneyInput(amountInput))}</b>.
                  </span>
                </div>
              )}

              {/* ALERTA EN VIVO SI SUPERA EL TOPE DIARIO */}
              {formLimitCheck.isOver && (
                <div className="rounded-2xl p-3.5 bg-[#FF0000] text-white space-y-3 shadow-md shadow-red-600/20">
                  <div className="flex items-start gap-2.5">
                    <AlertTriangle className="w-5 h-5 text-white shrink-0 mt-0.5" />
                    <div className="text-xs leading-snug">
                      <p className="font-extrabold text-white">
                        Supera tu tope diario de {formatARS(formLimitCheck.limit)}
                      </p>
                      <p className="text-white/95 mt-0.5">
                        {formLimitCheck.existingOnDay > 0
                          ? `Ese día ya tiene ${formatARS(formLimitCheck.existingOnDay)}. Con este pago llegás a ${formatARS(formLimitCheck.projectedTotal)} (+${formatARS(formLimitCheck.excess)} sobre el límite).`
                          : `Este pago supera tu límite diario en ${formatARS(formLimitCheck.excess)}.`}
                      </p>
                    </div>
                  </div>

                  {formLimitCheck.suggestion && (
                    <button
                      type="button"
                      onClick={() => {
                        setDueDateInput(formLimitCheck.suggestion!.dateStr);
                        setAllowUrgencyOverride(false);
                      }}
                      className="w-full py-2 px-3 rounded-xl bg-white text-slate-950 font-bold text-xs hover:bg-slate-100 transition-colors text-center"
                    >
                      Pasar al {format(parseISO(formLimitCheck.suggestion.dateStr), "EEE d 'de' MMM", { locale: es })} (cupo libre: {formatARS(formLimitCheck.suggestion.freeRoom)})
                    </button>
                  )}

                  <label className="flex items-center gap-2.5 pt-2 border-t border-white/20 cursor-pointer text-xs font-bold text-white">
                    <Checkbox
                      checked={allowUrgencyOverride}
                      onCheckedChange={(v) => setAllowUrgencyOverride(Boolean(v))}
                      className="border-white data-[state=checked]:bg-white data-[state=checked]:text-[#FF0000]"
                    />
                    <span>Autorizar por urgencia (permitir superar el tope)</span>
                  </label>
                </div>
              )}

              <div className="flex items-center gap-2.5 bg-slate-50 rounded-xl p-3 border border-slate-200/80">
                <Checkbox
                  id="isEstimated"
                  checked={isEstimated}
                  onCheckedChange={(v) => setIsEstimated(Boolean(v))}
                />
                <label htmlFor="isEstimated" className="text-xs font-medium text-slate-800 cursor-pointer">
                  Es un monto aproximado (lo ajusto al momento de pagar)
                </label>
              </div>

              <div className={cn('grid gap-3 items-end', !editingItem ? 'grid-cols-2' : 'grid-cols-1')}>
                <div className="space-y-1.5">
                  <Label className="text-xs font-bold text-slate-800 h-4 flex items-center">
                    Categoría
                  </Label>
                  <Select value={category} onValueChange={(v) => setCategory(v as PaymentCategory)}>
                    <SelectTrigger className={SELECT_TRIGGER_CLASS}>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {Object.entries(CATEGORY_LABELS).map(([k, label]) => (
                        <SelectItem key={k} value={k} className="text-xs font-semibold">
                          {label}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>

                {!editingItem && (
                  <div className="space-y-1.5">
                    <Label className="text-xs font-bold text-slate-800 h-4 flex items-center gap-1">
                      <Repeat className="w-3.5 h-3.5 text-slate-500" />
                      <span>Repetición</span>
                    </Label>
                    <Select value={recurrence} onValueChange={(v) => setRecurrence(v as RecurrenceType)}>
                      <SelectTrigger className={SELECT_TRIGGER_CLASS}>
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="NONE" className="text-xs font-semibold">Solo esta vez</SelectItem>
                        <SelectItem value="WEEKLY" className="text-xs font-semibold">Semanal (próximas 4 sem.)</SelectItem>
                        <SelectItem value="BIWEEKLY" className="text-xs font-semibold">Cada 15 días (x4)</SelectItem>
                        <SelectItem value="MONTHLY" className="text-xs font-semibold">Mensual (próximos 3 meses)</SelectItem>
                      </SelectContent>
                    </Select>
                  </div>
                )}
              </div>

              <div className="space-y-1.5">
                <Label className="text-xs font-bold text-slate-800 block">
                  Descripción o nota (opcional)
                </Label>
                <Input
                  value={concept}
                  onChange={(e) => setConcept(e.target.value)}
                  placeholder="Ej: Reposición semanal gaseosas, boleta pendiente..."
                  className={cn(INPUT_CLASS, 'font-medium')}
                />
              </div>

              <DialogFooter className="pt-3 border-t border-slate-100 gap-2">
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => setIsFormOpen(false)}
                  className="h-11 rounded-xl font-bold text-xs border-slate-200 text-slate-700"
                >
                  Cancelar
                </Button>
                <Button
                  type="submit"
                  disabled={isSaving || (formLimitCheck.isOver && !allowUrgencyOverride)}
                  className="h-11 px-6 rounded-xl bg-[#FF0000] hover:bg-red-700 disabled:bg-slate-200 disabled:text-slate-400 text-white font-bold text-xs"
                >
                  {isSaving ? <Loader2 className="w-4 h-4 animate-spin" /> : editingItem ? 'Guardar cambios' : 'Agendar pago'}
                </Button>
              </DialogFooter>
            </form>
          </DialogContent>
        </Dialog>

        {/* MODAL: CONFIRMAR PAGO */}
        <Dialog open={!!payingItem} onOpenChange={(open) => !open && setPayingItem(null)}>
          <DialogContent className="max-w-md rounded-3xl p-6 bg-white border border-slate-200 shadow-2xl">
            <DialogHeader className="text-left space-y-1">
              <DialogTitle className="text-lg font-extrabold tracking-tight text-slate-950">
                Registrar pago realizado
              </DialogTitle>
              <DialogDescription className="text-xs text-slate-600 font-medium">
                {payingItem?.providerName} · Previsto: <span className="font-bold text-slate-950">{formatARS(payingItem?.amount || 0)}</span>
              </DialogDescription>
            </DialogHeader>

            <div className="space-y-4 mt-2">
              <div className="space-y-1.5">
                <Label className="text-xs font-bold text-slate-800 block">
                  Monto real pagado
                </Label>
                <div className="relative">
                  <span className="absolute left-4 top-1/2 -translate-y-1/2 text-xl font-extrabold text-slate-400 pointer-events-none">
                    $
                  </span>
                  <Input
                    type="text"
                    inputMode="decimal"
                    value={payAmountInput}
                    onChange={(e) => setPayAmountInput(sanitizeMoneyInput(e.target.value))}
                    placeholder="0"
                    className="h-13 pl-9 pr-4 rounded-xl bg-slate-50 border-slate-200 text-2xl font-extrabold text-slate-950 tabular-nums tracking-tight focus-visible:ring-2 focus-visible:ring-slate-900/15 focus-visible:border-slate-900 focus-visible:ring-offset-0"
                  />
                </div>
                <p className="text-xs text-slate-500">
                  Si el importe cambió o hacés un pago parcial, editalo directamente acá.
                </p>
              </div>

              {/* Pago Parcial Automático */}
              {payRemainderPreview > 0 && (
                <div className="rounded-2xl p-3.5 bg-slate-50 border border-slate-200 space-y-2.5">
                  <div className="flex items-start gap-2.5">
                    <Checkbox
                      id="rescheduleRem"
                      checked={rescheduleRemainder}
                      onCheckedChange={(v) => setRescheduleRemainder(Boolean(v))}
                    />
                    <label htmlFor="rescheduleRem" className="text-xs font-semibold text-slate-800 cursor-pointer leading-snug">
                      Pago parcial: agendar el saldo de <span className="font-extrabold text-slate-950">{formatARS(payRemainderPreview)}</span> para otra fecha
                    </label>
                  </div>
                  {rescheduleRemainder && (
                    <Input
                      type="date"
                      value={remainderDateInput}
                      onChange={(e) => setRemainderDateInput(e.target.value)}
                      className="h-10 rounded-xl bg-white border-slate-200 font-semibold text-xs focus-visible:ring-2 focus-visible:ring-slate-900/15 focus-visible:border-slate-900"
                    />
                  )}
                </div>
              )}

              {/* Método de Pago */}
              <div className="space-y-1.5">
                <Label className="text-xs font-bold text-slate-800 block">
                  ¿Cómo pagaste?
                </Label>
                <div className="grid grid-cols-2 gap-2.5">
                  <button
                    type="button"
                    onClick={() => setPayMethod('cash')}
                    className={cn(
                      'h-11 rounded-xl border font-bold text-xs flex items-center justify-center gap-2 transition-all',
                      payMethod === 'cash'
                        ? 'bg-slate-950 border-slate-950 text-white'
                        : 'bg-white border-slate-200 text-slate-700 hover:bg-slate-50'
                    )}
                  >
                    <Banknote className="w-4 h-4" /> Efectivo
                  </button>
                  <button
                    type="button"
                    onClick={() => setPayMethod('transfer')}
                    className={cn(
                      'h-11 rounded-xl border font-bold text-xs flex items-center justify-center gap-2 transition-all',
                      payMethod === 'transfer'
                        ? 'bg-slate-950 border-slate-950 text-white'
                        : 'bg-white border-slate-200 text-slate-700 hover:bg-slate-50'
                    )}
                  >
                    <ArrowRightLeft className="w-4 h-4" /> Transferencia
                  </button>
                </div>
              </div>

              {/* Descontar de caja */}
              {payMethod === 'cash' && (
                <div className="flex items-start gap-2.5 bg-slate-50 rounded-xl p-3.5 border border-slate-200">
                  <Checkbox
                    id="deductCash"
                    checked={deductFromCash}
                    onCheckedChange={(v) => setDeductFromCash(Boolean(v))}
                    className="mt-0.5"
                  />
                  <label htmlFor="deductCash" className="text-xs text-slate-900 cursor-pointer leading-snug">
                    <span className="font-bold block">Descontar automáticamente de la caja del día</span>
                    <span className="text-[11px] text-slate-500">
                      Destildalo si lo pagaste con plata guardada afuera de la caja registradora.
                    </span>
                  </label>
                </div>
              )}
            </div>

            <DialogFooter className="pt-4 border-t border-slate-100 gap-2 mt-2">
              <Button
                type="button"
                variant="outline"
                onClick={() => setPayingItem(null)}
                className="h-11 rounded-xl font-bold text-xs border-slate-200 text-slate-700"
              >
                Cancelar
              </Button>
              <Button
                type="button"
                disabled={isPaying}
                onClick={handleConfirmPay}
                className="h-11 px-6 rounded-xl bg-[#FF0000] hover:bg-red-700 text-white font-bold text-xs"
              >
                {isPaying ? <Loader2 className="w-4 h-4 animate-spin" /> : 'Confirmar pago'}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>

        {/* MODAL: REPROGRAMAR FECHA */}
        <Dialog open={!!reschedulingItem} onOpenChange={(open) => !open && setReschedulingItem(null)}>
          <DialogContent className="max-w-sm rounded-3xl p-6 bg-white border border-slate-200 shadow-2xl">
            <DialogHeader className="text-left space-y-1">
              <DialogTitle className="text-base font-extrabold tracking-tight text-slate-950">
                Reprogramar pago
              </DialogTitle>
              <DialogDescription className="text-xs text-slate-600 font-medium">
                {reschedulingItem?.providerName} · <span className="font-bold text-slate-950">{formatARS(reschedulingItem?.amount || 0)}</span>
              </DialogDescription>
            </DialogHeader>

            <div className="space-y-3 mt-2">
              <div className="grid grid-cols-3 gap-2">
                {[
                  { label: 'Mañana', days: 1 },
                  { label: '+3 días', days: 3 },
                  { label: '+7 días', days: 7 },
                ].map((opt) => (
                  <Button
                    key={opt.label}
                    type="button"
                    variant="outline"
                    onClick={() => {
                      setNewDueDateInput(format(addDays(today, opt.days), 'yyyy-MM-dd'));
                      setRescheduleUrgencyOverride(false);
                    }}
                    className="h-9 rounded-xl text-xs font-bold border-slate-200 text-slate-800"
                  >
                    {opt.label}
                  </Button>
                ))}
              </div>

              <div className="space-y-1.5">
                <Label className="text-xs font-bold text-slate-800 block">
                  Nueva fecha
                </Label>
                <Input
                  type="date"
                  value={newDueDateInput}
                  onChange={(e) => {
                    setNewDueDateInput(e.target.value);
                    setRescheduleUrgencyOverride(false);
                  }}
                  className={INPUT_CLASS}
                />
              </div>

              {rescheduleLimitCheck?.isOver && (
                <div className="rounded-2xl p-3 bg-[#FF0000] text-white space-y-2.5">
                  <div className="flex items-start gap-2 text-xs leading-snug">
                    <AlertTriangle className="w-4 h-4 text-white shrink-0 mt-0.5" />
                    <div>
                      <p className="font-extrabold">Supera el tope de {formatARS(rescheduleLimitCheck.limit)}</p>
                      <p className="text-white/95 mt-0.5">
                        Quedarían {formatARS(rescheduleLimitCheck.projectedTotal)} ese día (+{formatARS(rescheduleLimitCheck.excess)}).
                      </p>
                    </div>
                  </div>
                  {rescheduleLimitCheck.suggestion && (
                    <button
                      type="button"
                      onClick={() => {
                        setNewDueDateInput(rescheduleLimitCheck.suggestion!.dateStr);
                        setRescheduleUrgencyOverride(false);
                      }}
                      className="w-full py-1.5 px-2.5 rounded-xl bg-white text-slate-950 font-bold text-[11px] hover:bg-slate-100"
                    >
                      Mover al {format(parseISO(rescheduleLimitCheck.suggestion.dateStr), "EEE d 'de' MMM", { locale: es })} (libre: {formatARS(rescheduleLimitCheck.suggestion.freeRoom)})
                    </button>
                  )}
                  <label className="flex items-center gap-2 pt-1.5 border-t border-white/20 cursor-pointer text-[11px] font-bold">
                    <Checkbox
                      checked={rescheduleUrgencyOverride}
                      onCheckedChange={(v) => setRescheduleUrgencyOverride(Boolean(v))}
                      className="border-white data-[state=checked]:bg-white data-[state=checked]:text-[#FF0000]"
                    />
                    <span>Autorizar por urgencia</span>
                  </label>
                </div>
              )}
            </div>

            <DialogFooter className="pt-4 border-t border-slate-100 gap-2 mt-2">
              <Button
                type="button"
                variant="outline"
                onClick={() => setReschedulingItem(null)}
                className="h-10 rounded-xl font-bold text-xs border-slate-200 text-slate-700"
              >
                Cancelar
              </Button>
              <Button
                type="button"
                disabled={isRescheduling || (rescheduleLimitCheck?.isOver && !rescheduleUrgencyOverride)}
                onClick={handleConfirmReschedule}
                className="h-10 px-5 rounded-xl bg-slate-950 hover:bg-black disabled:bg-slate-200 disabled:text-slate-400 text-white font-bold text-xs"
              >
                {isRescheduling ? <Loader2 className="w-4 h-4 animate-spin" /> : 'Guardar fecha'}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      </div>
    </RoleGuard>
  );
}
