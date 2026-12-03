"use client";

import Image from "next/image";
import NavigationDrawer from "./NavigationDrawer";
import MultiServicePanel from "./MultiServicePanel";
import {useVehicleAutofill} from "./use-vehicle-autofill";
import MultiServiceOrdersPanel from "./MultiServiceOrdersPanel";
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { getSidebarCollapsed, getServerSidebarCollapsed, subscribeSidebarCollapsed, toggleSidebarCollapsed } from "./sidebar-state";
import ServiceProcess, { ProcessBadge } from "./ServiceProcess";
import BookingProgress from "./BookingProgress";
import ScheduleBookingCard from "./ScheduleBookingCard";
import PaymentDialog from "./PaymentDialog";
import NoteHistory, { NotePreview } from "./NoteHistory";
import type { NoteSummary, NoteTarget } from "./note-history";
import type { DashboardQueue } from "./dashboard-queues";
import BookingFilters from "./BookingFilters";
import BookingActionMenu from "./BookingActionMenu";
import { nextSort, sortBookings, type BookingSort, type BookingSortKey } from "./booking-sort";
import { matchesBookingFilters, type ServiceFilter, type PaymentFilter } from "./booking-filters";
import { formatProcessTimestamp, type ProcessState } from "./service-process";
import ReportsView from "./reports/ReportsView";
import { parseManufactureYear } from "./manufacture-year";
import { matchesPreorderFilter, operationalPreorderStatus, type PreorderFilter } from "./preorder-status";
import { runDashboardStartup } from "./dashboard-startup";
import { returnIneligibleReason } from "./booking-return";
import { hasBookingDeleteEvidence } from "./booking-delete";
import { balance, isActiveBooking, type DashboardSummary } from "./dashboard-metrics";

type Status = "Баталгаажсан" | "Хүлээгдэж буй" | "Суурилуулж байна" | "Дууссан" | "Цуцлагдсан" | "cancelled";
type Role = "admin" | "operator" | "mechanic";
type PreorderStatus = "new" | "contacted" | "converted" | "cancelled";
type Booking = ProcessState & Partial<NoteSummary> & {
  id: number;
  bookingNo: string;
  createdAt?: string | null;
  customer: string;
  phone: string;
  plate: string;
  vehicle: string;
  manufactureYear?: number | null;
  productId?: number;
  productName?: string;
  branch: string;
  date: string;
  time: string;
  totalPrice?: number;
  advance?: number;
  finalPaid?: number;
  receipt?: string;
  hasArrived?: boolean;
  status: Status;
  advancePaid?: boolean;
  balancePaid?: boolean;
  advanceType?: string | null;
  advanceNote?: string;
};
type FormState = {
  customer: string;
  phone: string;
  plate: string;
  vehicle: string;
  manufactureYear: string;
  productId: string;
  branch: string;
  date: string;
  time: string;
  totalPrice: string;
  advance: string;
  receipt: string;
  advanceType: string;
  advanceNote: string;
};
type AppUser = {
  id: number;
  email: string;
  role: Role;
  active: boolean;
  protected?: boolean;
};
type Product = { id: number; name: string; price: number; active: boolean };
type PreBooking = Partial<NoteSummary> & {
  id: number;
  customer: string;
  phone: string;
  vehicle: string;
  plate: string | null;
  manufactureYear?: number | null;
  source: string;
  note: string;
  status: PreorderStatus;
  convertedBookingId?: number | null;
  createdAt: string;
  updatedAt: string;
};
type AuditLog = {
  id: number;
  actorEmail: string;
  actorRole: string | null;
  action: string;
  entityType: string;
  entityId: number | null;
  entityRef: string | null;
  displayPlate?: string | null;
  details: Record<string, unknown>;
  createdAt: string;
};
type DuplicateResult = {
  phoneMatch?: { customer: string; plate: string; latestBookingDate: string };
  plateHistory?: { plate: string; vehicle: string; manufactureYear: number | null; bookingNo: string; bookingDate: string; status: string };
  activeBooking?: { bookingNo: string; branch: string; bookingDate: string; bookingTime: string; status: string };
  exactDuplicate?: boolean;
};
type OptionalLoadStatus = "idle" | "loading" | "loaded" | "error";
type ResourceRequest = { token: symbol; controller: AbortController };
const branches = ["16-ын салбар", "Нарны замын салбар", "3-р салбар"];
const BOOKING_CAPACITY = 3;
const BUILD_ID = process.env.NEXT_PUBLIC_BUILD_ID;
const BUILD_LABEL = BUILD_ID ? `v1.0.0 · ${BUILD_ID.slice(0, 7)}` : process.env.NODE_ENV === "development" ? "v1.0.0 · local" : "v1.0.0";
const roleLabel = (role: Role) => role === "admin" ? "Админ" : role === "operator" ? "Захиалгын ажилтан" : "Механик";
async function fetchWithTimeout(url: string, signal: AbortSignal) {
  const controller = new AbortController();
  const abort = () => controller.abort();
  const timeout = setTimeout(abort, 15000);
  signal.addEventListener("abort", abort, { once: true });
  try {
    const response = await fetch(url, { signal: controller.signal, cache: "no-store" });
    if (!response.ok) throw new Error(`${url} returned ${response.status}`);
    return response.json();
  } finally {
    clearTimeout(timeout);
    signal.removeEventListener("abort", abort);
  }
}
async function clientRequest(url: string, init: RequestInit = {}) {
  const controller = new AbortController();
  const timeout = window.setTimeout(() => controller.abort(), 15000);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } finally {
    window.clearTimeout(timeout);
  }
}
const money = new Intl.NumberFormat("mn-MN");
const iso = (d = new Date()) => {
  const x = new Date(d.getTime() - d.getTimezoneOffset() * 60000);
  return x.toISOString().slice(0, 10);
};
const emptyForm = (date = iso()): FormState => ({
  customer: "",
  phone: "",
  plate: "",
  vehicle: "",
  manufactureYear: "",
  productId: "",
  branch: branches[0],
  date,
  time: "09:00",
  totalPrice: "",
  advance: "",
  receipt: "",
  advanceType: "",
  advanceNote: "",
});
const addDays = (date: string, n: number) => {
  const d = new Date(`${date}T12:00:00`);
  d.setDate(d.getDate() + n);
  return iso(d);
};
const dateLabel = (value: string) =>
  new Intl.DateTimeFormat("mn-MN", {
    month: "short",
    day: "numeric",
    weekday: "short",
  }).format(new Date(`${value}T12:00:00`));
const preorderDate = (value: string) =>
  new Intl.DateTimeFormat("mn-MN", {
    day: "2-digit",
    month: "short",
    year: "numeric",
  }).format(new Date(value));
const preorderSource = (source: string) =>
  source === "facebook" ? "Facebook" : source === "website" ? "Website" : "Гараар";

export const dynamic = "force-dynamic";

export default function Home() {
  const sidebarCollapsed = useSyncExternalStore(subscribeSidebarCollapsed, getSidebarCollapsed, getServerSidebarCollapsed);
  const [authStatus, setAuthStatus] = useState<"loading" | "authenticated" | "unauthenticated">("loading");
  const [dashboardStatus, setDashboardStatus] = useState<"loading" | "loaded" | "error">("loading");
  const requestControllerRef = useRef<AbortController | null>(null);
  const [view, setView] = useState<
    "dashboard" | "new" | "schedule" | "reports" | "users" | "preorders" | "audit"
  >("dashboard");
  const [noteTarget, setNoteTarget] = useState<NoteTarget | null>(null);
  const [returnTarget, setReturnTarget] = useState<Booking | null>(null);
  const [returnBusy, setReturnBusy] = useState(false);
  const [returnError, setReturnError] = useState("");
  const returnRequestRef = useRef(false);
  const [bookings, setBookings] = useState<Booking[]>([]);
  const [mixedLpgCapacity,setMixedLpgCapacity]=useState<{branch:string;date:string;count:number}[]>([]);
  const mixedLpgCount=(branch:string,date:string)=>mixedLpgCapacity.find(x=>x.branch===branch&&x.date===date)?.count??0;
  const [dashboardSummary, setDashboardSummary] = useState<DashboardSummary | null>(null);
  const [summaryStatus, setSummaryStatus] = useState<OptionalLoadStatus>("idle");
  const summaryRequestRef = useRef<ResourceRequest | null>(null);
  const [preOrders, setPreOrders] = useState<PreBooking[]>([]);
  const [dashboardBranch, setDashboardBranch] = useState("");
  const [dashboardQueue, setDashboardQueue] = useState<DashboardQueue | "">("");
  const [queueBookings, setQueueBookings] = useState<Booking[]>([]);
  const [queueStatus, setQueueStatus] = useState<OptionalLoadStatus>("idle");
  const [queueRetry, setQueueRetry] = useState(0);
  const dashboardBranchRef = useRef("");
  const [search, setSearch] = useState("");
  const [serviceFilter, setServiceFilter] = useState<ServiceFilter>("");
  const [paymentFilter, setPaymentFilter] = useState<PaymentFilter>("");
  const [bookingSort, setBookingSort] = useState<BookingSort>(null);
  const [notice, setNotice] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [updatingBookingId, setUpdatingBookingId] = useState<number | null>(null);
  const [form, setForm] = useState<FormState>(() => emptyForm());
  const [weekStart, setWeekStart] = useState(iso());
  const [processBooking, setProcessBooking] = useState<Booking | null>(null);
  const [editing, setEditing] = useState<Booking | null>(null);
  const [paymentTarget, setPaymentTarget] = useState<Booking | null>(null);
  const [me, setMe] = useState<{
    email: string;
    name: string;
    role: Role;
    operations0015Enabled?: boolean;
  } | null>(null);
  const [users, setUsers] = useState<AppUser[]>([]);
  const [userEmail, setUserEmail] = useState("");
  const [userPassword, setUserPassword] = useState("");
  const [userRole, setUserRole] = useState<Role>("operator");
  const [products, setProducts] = useState<Product[]>([]);
  const [productsStatus, setProductsStatus] = useState<OptionalLoadStatus>("idle");
  const [usersStatus, setUsersStatus] = useState<OptionalLoadStatus>("idle");
  const usersRequestRef = useRef<ResourceRequest | null>(null);
  const productsRequestRef = useRef<ResourceRequest | null>(null);
  const productsRefreshPendingRef = useRef(false);
  const [preordersStatus, setPreordersStatus] = useState<OptionalLoadStatus>("idle");
  const preordersRequestRef = useRef(0);
  const [productName, setProductName] = useState("");
  const [productPrice, setProductPrice] = useState("");
  const [preorderForm, setPreorderForm] = useState({
    customer: "",
    phone: "",
    vehicle: "",
    plate: "",
    manufactureYear: "",
    note: "",
  });
  const [pendingPreorderId, setPendingPreorderId] = useState<number | null>(null);
  const [preorderSearch, setPreorderSearch] = useState("");
  const [preorderStatusFilter, setPreorderStatusFilter] = useState<PreorderFilter>("active");
  const [preorderToCancel, setPreorderToCancel] = useState<PreBooking | null>(null);
  const [cancellingPreorder, setCancellingPreorder] = useState(false);
  const preorderCancelRequestRef = useRef(false);
  const [preorderCancelError, setPreorderCancelError] = useState("");
  const [preorderSourceFilter, setPreorderSourceFilter] = useState("");
  const [preorderModalOpen, setPreorderModalOpen] = useState(false);
  const [duplicateCheck, setDuplicateCheck] = useState<DuplicateResult | null>(null);
  const [preorderDuplicateCheck, setPreorderDuplicateCheck] = useState<DuplicateResult | null>(null);
  const loadBookings = async (signal: AbortSignal) => {
    const bookingData = await fetchWithTimeout("/api/bookings", signal) as { bookings?: Booking[];mixedLpgCapacity?:{branch:string;date:string;count:number}[] };
    setBookings(bookingData.bookings || []);
    setMixedLpgCapacity(bookingData.mixedLpgCapacity||[]);
  };
  const loadDashboardSummary = async (parentSignal?: AbortSignal) => {
    if (parentSignal?.aborted) return;
    summaryRequestRef.current?.controller.abort();
    const controller = new AbortController();
    const token = Symbol();
    const abort = () => controller.abort();
    parentSignal?.addEventListener("abort", abort, { once: true });
    summaryRequestRef.current = { token, controller };
    setSummaryStatus("loading");
    try {
      const data = await fetchWithTimeout(`/api/dashboard-summary?${new URLSearchParams({ branch: dashboardBranchRef.current })}`, controller.signal) as DashboardSummary;
      if (summaryRequestRef.current?.token !== token) return;
      if (![data.programmingPending, data.installationPending, data.workPending].every(
        (value) => Number.isSafeInteger(value) && value >= 0) ||
        (data.advanceUnpaid != null && (!Number.isSafeInteger(data.advanceUnpaid) || data.advanceUnpaid < 0)) ||
        (data.outstandingBalance != null &&
          (!Number.isSafeInteger(data.outstandingBalance) || data.outstandingBalance < 0)) ||
        (data.outstandingCount != null &&
          (!Number.isSafeInteger(data.outstandingCount) || data.outstandingCount < 0)) ||
        (data.outstandingBalance != null) !== (data.outstandingCount != null)) {
        throw new Error("Invalid dashboard summary response");
      }
      setDashboardSummary(data);
      setSummaryStatus("loaded");
    } catch (error) {
      if (summaryRequestRef.current?.token !== token) return;
      if (controller.signal.aborted) {
        setSummaryStatus("idle");
        return;
      }
      console.error("Dashboard summary failed to load", error);
      setDashboardSummary(null);
      setSummaryStatus("error");
    } finally {
      parentSignal?.removeEventListener("abort", abort);
      if (summaryRequestRef.current?.token === token) summaryRequestRef.current = null;
    }
  };
  const reload = async () => {
    requestControllerRef.current?.abort();
    const controller = new AbortController();
    requestControllerRef.current = controller;
    setDashboardStatus("loading");
    try {
      if (!me) throw new Error("Authenticated user is unavailable");
      void loadDashboardSummary(controller.signal);
      await loadBookings(controller.signal);
      setDashboardStatus("loaded");
      return true;
    } catch (error) {
      if (controller.signal.aborted) return false;
      console.error("Initial application data failed to load", error);
      setDashboardStatus("error");
      return false;
    }
  };
  // Multi-service mutations already refresh their own panel. Refresh the legacy
  // capacity/list/summary without entering the global BootScreen and unmounting
  // expanded order cards, form state or the pending payment idempotency key.
  const refreshAfterServiceMutation = async () => {
    requestControllerRef.current?.abort();
    const controller = new AbortController();
    requestControllerRef.current = controller;
    try {
      void loadDashboardSummary(controller.signal);
      await loadBookings(controller.signal);
    } catch (error) {
      if (!controller.signal.aborted) console.error("Service-related legacy refresh failed", error);
    }
  };
  const loadUsers = async () => {
    if (usersRequestRef.current || usersStatus === "loading" || usersStatus === "loaded") return;
    const controller = new AbortController();
    const requestToken = Symbol();
    usersRequestRef.current = { token: requestToken, controller };
    setUsersStatus("loading");
    try {
      const data = await fetchWithTimeout("/api/users", controller.signal) as { users?: AppUser[] };
      if (usersRequestRef.current?.token !== requestToken) return;
      setUsers(data.users || []);
      setUsersStatus("loaded");
    } catch (error) {
      if (usersRequestRef.current?.token !== requestToken) return;
      if (controller.signal.aborted && error instanceof DOMException && error.name === "AbortError") {
        setUsersStatus("idle");
        return;
      }
      console.error("Users section failed to load", error);
      setUsersStatus("error");
    } finally {
      if (usersRequestRef.current?.token === requestToken) usersRequestRef.current = null;
    }
  };
  const loadProducts = async (refresh = false) => {
    if (productsRequestRef.current) {
      if (refresh) productsRefreshPendingRef.current = true;
      return;
    }
    if (!refresh && (productsStatus === "loading" || productsStatus === "loaded")) return;
    const controller = new AbortController();
    const requestToken = Symbol();
    productsRequestRef.current = { token: requestToken, controller };
    setProductsStatus("loading");
    try {
      const data = await fetchWithTimeout("/api/products", controller.signal) as { products?: Product[] };
      if (productsRequestRef.current?.token !== requestToken) return;
      setProducts(data.products || []);
      setProductsStatus("loaded");
    } catch (error) {
      if (productsRequestRef.current?.token !== requestToken) return;
      if (controller.signal.aborted && error instanceof DOMException && error.name === "AbortError") {
        setProductsStatus("idle");
        return;
      }
      console.error("Products section failed to load", error);
      setProductsStatus("error");
    } finally {
      if (productsRequestRef.current?.token === requestToken) {
        productsRequestRef.current = null;
        if (productsRefreshPendingRef.current) {
          productsRefreshPendingRef.current = false;
          void loadProducts(true);
        }
      }
    }
  };
  const loadPreOrders = async () => {
    if (preordersStatus === "loading" || preordersStatus === "loaded") return;
    const requestToken = ++preordersRequestRef.current;
    setPreordersStatus("loading");
    try {
      const data = await fetchWithTimeout("/api/preorders", new AbortController().signal) as { preBookings?: PreBooking[] };
      if (preordersRequestRef.current !== requestToken) return;
      setPreOrders(data.preBookings || []);
      setPreordersStatus("loaded");
    } catch (error) {
      if (preordersRequestRef.current !== requestToken) return;
      console.error("Preorders section failed to load", error);
      setPreordersStatus("error");
    }
  };
  useEffect(() => {
    const controller = new AbortController();
    requestControllerRef.current = controller;
    let active = true;
    (async () => {
      // Summary authorizes itself and starts alongside /api/me and /api/bookings.
      void Promise.resolve().then(() => loadDashboardSummary(controller.signal));
      // /api/me and /api/bookings both start immediately; /api/bookings
      // authorizes itself and does not need to wait for /api/me first.
      const result = await runDashboardStartup<{ role: Role; email: string; name: string; operations0015Enabled?: boolean }>({
        fetchMe: (signal) => fetchWithTimeout("/api/me", signal) as Promise<{ user?: { role: Role; email: string; name: string; operations0015Enabled?: boolean } }>,
        fetchBookings: (signal) => loadBookings(signal),
        signal: controller.signal,
      });
      if (!active || result.kind === "aborted") return;
      if (result.kind === "unauthenticated") {
        console.error("Initial application startup failed", result.reason);
        setDashboardStatus("error");
        setAuthStatus("unauthenticated");
        window.location.replace("/login");
        return;
      }
      setMe(result.user);
      setAuthStatus("authenticated");
      if (result.bookingsError) {
        console.error("Initial application startup failed", result.bookingsError);
        setDashboardStatus("error");
        return;
      }
      setDashboardStatus("loaded");
    })();
    return () => { active = false; controller.abort(); summaryRequestRef.current?.controller.abort(); };
  }, []);
  const canEdit = me?.role === "admin" || me?.role === "operator",
    isMechanic = me?.role === "mechanic";
  const vehicleLookup=useVehicleAutofill(form,setForm,view==="new"&&canEdit&&!pendingPreorderId);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const closeMobileMenu = useCallback(() => setMobileMenuOpen(false), []);
  const workspaceRef = useRef<HTMLElement>(null);
  useEffect(() => {
    if (window.matchMedia("(max-width: 720px)").matches) workspaceRef.current?.scrollTo({ top: 0 });
  }, [view]);
  useEffect(() => {
    if (view !== "new" || (!form.phone.trim() && !form.plate.trim())) {
      setDuplicateCheck(null);
      return;
    }
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 15000);
    const timer = setTimeout(() => {
      const params = new URLSearchParams({ phone: form.phone, plate: form.plate, bookingDate: form.date, bookingTime: form.time });
      fetch(`/api/bookings/duplicate-check?${params}`, { signal: controller.signal })
        .then((response) => response.ok ? response.json() : { duplicate: null })
        .then((data: { duplicate?: DuplicateResult }) => setDuplicateCheck(data.duplicate || null))
        .catch(() => undefined);
    }, 500);
    return () => { clearTimeout(timer); clearTimeout(timeout); controller.abort(); };
  }, [view, form.phone, form.plate, form.date, form.time]);
  useEffect(() => {
    if (!preorderModalOpen || (!preorderForm.phone.trim() && !preorderForm.plate.trim())) {
      setPreorderDuplicateCheck(null);
      return;
    }
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 15000);
    const timer = setTimeout(() => {
      const params = new URLSearchParams({ phone: preorderForm.phone, plate: preorderForm.plate });
      fetch(`/api/bookings/duplicate-check?${params}`, { signal: controller.signal })
        .then((response) => response.ok ? response.json() : { duplicate: null })
        .then((data: { duplicate?: DuplicateResult }) => setPreorderDuplicateCheck(data.duplicate || null))
        .catch(() => undefined);
    }, 500);
    return () => { clearTimeout(timer); clearTimeout(timeout); controller.abort(); };
  }, [preorderModalOpen, preorderForm.phone, preorderForm.plate]);
  useEffect(() => {
    if (authStatus !== "authenticated") return;
    const controller = new AbortController();
    void Promise.resolve().then(() => loadDashboardSummary(controller.signal));
    return () => controller.abort();
  }, [dashboardBranch, authStatus]);
  useEffect(() => {
    if (!dashboardQueue || authStatus !== "authenticated") return;
    const controller = new AbortController();
    void Promise.resolve().then(() => {
      if (!controller.signal.aborted) { setQueueStatus("loading"); setQueueBookings([]); }
    });
    const params = new URLSearchParams({ branch: dashboardBranch, dashboardQueue });
    void fetchWithTimeout(`/api/bookings?${params}`, controller.signal)
      .then(data => {
        if (controller.signal.aborted) return;
        setQueueBookings((data as { bookings: Booking[] }).bookings);
        setQueueStatus("loaded");
      }).catch(() => { if (!controller.signal.aborted) setQueueStatus("error"); });
    return () => controller.abort();
  }, [dashboardBranch, dashboardQueue, authStatus, bookings, queueRetry]);
  const openDashboardQueue = (queue: DashboardQueue) => {
    setSearch(""); setServiceFilter(""); setPaymentFilter("");
    setDashboardQueue(queue); setView("dashboard");
    setQueueRetry(value => value + 1);
    document.getElementById("dashboard-bookings")?.scrollIntoView({ behavior: "smooth" });
  };
  const openNew = (date = iso(), branch = branches[0], initialForm?: FormState, initialNotice = "") => {
    if (canEdit) void loadProducts();
    if (initialForm) setForm(initialForm);
    else {
      setForm(emptyForm(date));
      setForm((x) => ({ ...x, branch }));
    }
    setNotice(initialNotice);
    setView("new");
  };
  const visible = useMemo(() => {
    const k = search.toLowerCase().trim();
    const filtered = (dashboardQueue ? queueBookings : bookings).filter((b) =>
        (!dashboardBranch || b.branch === dashboardBranch) &&
        (!k || `${b.bookingNo} ${b.customer} ${b.phone} ${b.plate} ${b.vehicle}`
            .toLowerCase()
            .includes(k)) && matchesBookingFilters(b, serviceFilter, paymentFilter, balance(b)),
    );
    return sortBookings(filtered, bookingSort);
  }, [bookings, queueBookings, dashboardQueue, dashboardBranch, search, serviceFilter, paymentFilter, bookingSort]);
  const visiblePreorders = useMemo(() => {
    const query = preorderSearch.toLowerCase().trim();
    return preOrders.filter((item) => {
      const matchesQuery = !query || `${item.customer} ${item.phone} ${item.plate || ""}`.toLowerCase().includes(query);
      return matchesQuery && matchesPreorderFilter(item, preorderStatusFilter) && (!preorderSourceFilter || item.source === preorderSourceFilter);
    });
  }, [preOrders, preorderSearch, preorderStatusFilter, preorderSourceFilter]);
  if (authStatus === "loading" || (authStatus === "authenticated" && dashboardStatus === "loading")) return <BootScreen />;
  if (authStatus === "unauthenticated") return null;
  if (dashboardStatus === "error") return <AppLoadError onRetry={reload} />;
  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (submitting) return;
    const selectedCount = bookings.filter((b) => b.branch === form.branch && b.date === form.date && isActiveBooking(b)).length + mixedLpgCount(form.branch,form.date);
    if (selectedCount >= BOOKING_CAPACITY) {
      setNotice("Энэ салбарын тухайн өдрийн 3 захиалгын орон тоо дүүрсэн байна.");
      return;
    }
    setSubmitting(true);
    try {
      let duplicateOverride = Boolean(duplicateCheck?.activeBooking && !duplicateCheck.exactDuplicate && window.confirm("Энэ автомашинд өөр идэвхтэй захиалга байна. Шинэ захиалга үргэлжлүүлэн үүсгэх үү?"));
      if (duplicateCheck?.activeBooking && !duplicateOverride && !duplicateCheck.exactDuplicate) return;
      const requestBody = { ...form, duplicateOverride };
      const r = await clientRequest(pendingPreorderId ? `/api/preorders/${pendingPreorderId}` : "/api/bookings", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(requestBody),
      });
      const d = (await r.json()) as { booking?: Booking; error?: string };
      if (r.status === 409 && !duplicateOverride && d.error === "Энэ автомашинд идэвхтэй захиалга байна." && window.confirm("Энэ автомашинд өөр идэвхтэй захиалга байна. Шинэ захиалга үргэлжлүүлэн үүсгэх үү?")) {
        duplicateOverride = true;
        const retry = await clientRequest(pendingPreorderId ? `/api/preorders/${pendingPreorderId}` : "/api/bookings", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ ...form, duplicateOverride: true }) });
        const retryData = await retry.json() as { booking?: Booking; error?: string };
        if (!retry.ok || !retryData.booking) throw new Error(retryData.error || "Хадгалах боломжгүй.");
        if (pendingPreorderId) setPreOrders((items) => items.filter((item) => item.id !== pendingPreorderId));
        setBookings((x) => [retryData.booking!, ...x]);
        void loadDashboardSummary();
        setForm(emptyForm());
        setPendingPreorderId(null);
        setNotice(`${retryData.booking.bookingNo} амжилттай бүртгэгдлээ.`);
        setView("dashboard");
        return;
      }
      const booking = d.booking;
      if (!r.ok || !booking) throw new Error(d.error || "Хадгалах боломжгүй.");
      if (pendingPreorderId) setPreOrders((items) => items.filter((item) => item.id !== pendingPreorderId));
      setBookings((x) => [booking, ...x]);
      void loadDashboardSummary();
      setForm(emptyForm());
      setPendingPreorderId(null);
      setNotice(`${booking.bookingNo} амжилттай бүртгэгдлээ.`);
      setView("dashboard");
    } catch (err) {
      setNotice(err instanceof DOMException && err.name === "AbortError" ? "Сервертэй холбогдож чадсангүй. Дахин оролдоно уу." : err instanceof Error ? err.message : "Хадгалах боломжгүй.");
    } finally {
      setSubmitting(false);
    }
  }
  async function update(id: number, payload: Record<string, unknown>) {
    if (updatingBookingId !== null) return;
    setUpdatingBookingId(id);
    try {
      const r = await fetch(`/api/bookings/${id}`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(payload),
      });
      const d = (await r.json()) as { booking?: Booking; error?: string };
      if (!r.ok || !d.booking)
        throw new Error(d.error || "Шинэчлэх боломжгүй.");
      setBookings((x) => x.map((b) => (b.id === id ? { ...b, ...d.booking! } : b)));
      void loadDashboardSummary();
      setEditing(null);
      setNotice(`Захиалга #${id} шинэчлэгдлээ.`);
    } catch (err) {
      setNotice(err instanceof Error ? err.message : "Шинэчлэх боломжгүй.");
    } finally {
      setUpdatingBookingId(null);
    }
  }
  async function removeBooking(id: number) {
    if (!confirm(`Захиалга #${id}-г устгах уу?`)) return;
    const r = await fetch(`/api/bookings/${id}`, { method: "DELETE" });
    const d = await r.json();
    if (r.ok) {
      setBookings((x) => x.filter((b) => b.id !== id));
      void loadDashboardSummary();
      setNotice(`Захиалга #${id} устгагдлаа.`);
    } else setNotice(d.error || "Устгах боломжгүй.");
  }
  async function confirmReturn() {
    if (!returnTarget || !canEdit || !me?.operations0015Enabled || returnRequestRef.current) return;
    returnRequestRef.current = true; setReturnBusy(true); setReturnError("");
    try {
      const response = await fetch(`/api/bookings/${returnTarget.id}/return-to-preorder`, { method: "POST" });
      const data = await response.json() as { error?: string; preBooking?: PreBooking };
      if (!response.ok || !data.preBooking) throw new Error(data.error || "Буцаах боломжгүй.");
      setBookings(items => items.filter(item => item.id !== returnTarget.id));
      void loadDashboardSummary();
      preordersRequestRef.current++;
      setPreOrders(items => [data.preBooking!, ...items.filter(item => item.id !== data.preBooking!.id)]);
      setPreordersStatus("idle");
      setReturnTarget(null);
      setNotice("Урьдчилсан захиалга руу буцаалаа");
    } catch (error) { setReturnError(error instanceof Error ? error.message : "Буцаах боломжгүй."); }
    finally { returnRequestRef.current = false; setReturnBusy(false); }
  }
  async function saveUser(e: React.FormEvent) {
    e.preventDefault();
    const r = await fetch("/api/users", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        email: userEmail,
        password: userPassword,
        role: userRole,
      }),
    });
    const d = await r.json();
    if (!r.ok) {
      setNotice(d.error || "Хэрэглэгч хадгалах боломжгүй.");
      return;
    }
    setUserEmail("");
    setUserPassword("");
    setNotice("Хэрэглэгчийн эрх хадгалагдлаа.");
    loadUsers();
  }
  async function changeUser(id: number, payload: Record<string, unknown>) {
    await fetch(`/api/users/${id}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(payload),
    });
    loadUsers();
  }
  async function saveProduct(e: React.FormEvent) {
    e.preventDefault();
    const r = await fetch("/api/products", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: productName, price: Number(productPrice) }),
    });
    const d = await r.json();
    if (!r.ok) {
      setNotice(d.error || "Бүтээгдэхүүн хадгалах боломжгүй.");
      return;
    }
    setProductName("");
    setProductPrice("");
    setNotice("Бүтээгдэхүүн амжилттай бүртгэгдлээ.");
    void loadProducts(true);
  }
  async function changeProduct(id: number, payload: Record<string, unknown>) {
    const r = await fetch(`/api/products/${id}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(payload),
    });
    if (r.ok) void loadProducts(true);
  }
  async function createPreorder(e: React.FormEvent) {
    e.preventDefault();
    const payload = {
      ...preorderForm,
      source: "manual",
      status: "new",
      honeypot: "",
    };
    const r = await fetch("/api/preorders", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(payload),
    });
    const d = (await r.json()) as { error?: string; preBooking?: PreBooking };
    if (!r.ok || !d.preBooking) {
      setNotice(d.error || "Урьдчилсан захиалга хадгалах боломжгүй.");
      return;
    }
    setPreorderForm({
      customer: "",
      phone: "",
      vehicle: "",
      plate: "",
      manufactureYear: "",
      note: "",
    });
    setPreOrders((x) => [d.preBooking!, ...x]);
    setNotice("Урьдчилсан захиалга амжилттай бүртгэгдлээ.");
    setPreorderModalOpen(false);
    setView("preorders");
  }
  async function cancelPreorder() {
    if (!canEdit || !preorderToCancel || preorderCancelRequestRef.current || operationalPreorderStatus(preorderToCancel) !== "new") return;
    const id = preorderToCancel.id;
    preorderCancelRequestRef.current = true;
    setCancellingPreorder(true);
    setPreorderCancelError("");
    try {
      const r = await clientRequest(`/api/preorders/${id}`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ status: "cancelled" }),
      });
      const d = (await r.json()) as { error?: string; preBooking?: PreBooking };
      if (!r.ok || !d.preBooking) {
        throw new Error(d.error || "Төлөв шинэчлэх боломжгүй.");
      }
      setPreOrders((x) =>
        x.map((item) => (item.id === id ? d.preBooking! : item)),
      );
      setNotice("Урьдчилсан захиалгын төлөв шинэчлэгдлээ.");
      setPreorderToCancel(null);
    } catch (error) {
      setPreorderCancelError(error instanceof Error ? error.message : "Төлөв шинэчлэх боломжгүй.");
    } finally {
      preorderCancelRequestRef.current = false;
      setCancellingPreorder(false);
    }
  }
  async function updatePreorderYear(id: number, value: string) {
    const result = parseManufactureYear(value);
    if (result.error) {
      setNotice(result.error);
      return;
    }
    const response = await fetch(`/api/preorders/${id}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ manufactureYear: result.year }),
    });
    const data = await response.json() as { error?: string; preBooking?: PreBooking };
    if (!response.ok || !data.preBooking) {
      setNotice(data.error || "Үйлдвэрлэсэн оныг хадгалах боломжгүй.");
      return;
    }
    setPreOrders((items) => items.map((item) => item.id === id ? data.preBooking! : item));
    setNotice("Үйлдвэрлэсэн он хадгалагдлаа.");
  }
  function convertPreorder(item: PreBooking) {
    if (!canEdit || operationalPreorderStatus(item) !== "new") return;
    if (submitting) return;
    setPendingPreorderId(item.id);
    const initialForm: FormState = {
      customer: item.customer,
      phone: item.phone,
      plate: item.plate || "",
      vehicle: item.vehicle,
      manufactureYear: item.manufactureYear ? String(item.manufactureYear) : "",
      productId: "",
      branch: branches[0],
      date: iso(),
      time: "09:00",
      totalPrice: "",
      advance: "",
      receipt: "",
      advanceType: "",
      advanceNote: "",
    };
    openNew(iso(), branches[0], initialForm,
      "Үндсэн захиалга үүсгэхийн тулд бүтээгдэхүүн, салбар, цагийг сонгоно уу.");
  }
  function changeView(next: typeof view) {
    setMobileMenuOpen(false);
    if (next === "new") openNew();
    else if (next === "preorders") { loadPreOrders(); setView(next); setNotice(""); }
    else if (next === "users") {
      void loadUsers();
      void loadProducts();
      setView(next);
      setNotice("");
    }
    else {
      setView(next);
      setNotice("");
    }
  }
  const navigation = (
    <>
      <Nav a={view === "dashboard"} i="dashboard" on={() => changeView("dashboard")}>Хяналтын самбар</Nav>
      {canEdit && <Nav a={view === "new"} i="plus" on={() => changeView("new")}>Шинэ захиалга</Nav>}
      {canEdit && <Nav a={view === "preorders"} i="preorder" on={() => changeView("preorders")}>Урьдчилсан захиалга</Nav>}
      <Nav a={view === "schedule"} i="calendar" on={() => changeView("schedule")}>Цагийн хуваарь</Nav>
      {!isMechanic && <Nav a={view === "reports"} i="chart" on={() => changeView("reports")}>Тайлан</Nav>}
      {me?.role === "admin" && <Nav a={view === "users"} i="settings" on={() => changeView("users")}>Эрхийн тохиргоо</Nav>}
      {me?.role === "admin" && <Nav a={view === "audit"} i="history" on={() => changeView("audit")}>Үйл ажиллагааны түүх</Nav>}
    </>
  );
  return (
    <main className={`app-shell ${isMechanic ? "mechanic-view" : ""} ${sidebarCollapsed ? "sidebar-collapsed" : ""}`}>
      <aside className="sidebar">
        <button type="button" className="sidebar-toggle" onClick={toggleSidebarCollapsed}
          aria-expanded={!sidebarCollapsed} aria-controls="desktop-navigation"
          aria-label={sidebarCollapsed ? "Цэсийг дэлгэх" : "Цэсийг хураах"}
          title={sidebarCollapsed ? "Цэсийг дэлгэх" : "Цэсийг хураах"}>
          <span aria-hidden="true">{sidebarCollapsed ? "›" : "‹"}</span>
        </button>
        <div className="brand sidebar-brand" aria-label="GREEN ENGINE">
          <span className="brand-mark"><Image src="/green-engine-sidebar-icon.png" alt="" width={1254} height={1254} /></span>
          <strong className="brand-name">GREEN ENGINE</strong>
        </div>
        <nav id="desktop-navigation" aria-label="Үндсэн навигаци">{navigation}</nav>
        <UserBlock user={me} buildLabel={BUILD_LABEL} />
        <form action="/api/auth/signout" method="post"><button className="operator-signout" type="submit" aria-label="Систем гарах" data-tooltip="Систем гарах">
          <svg className="logout-icon" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="M9 4H4v16h5M10 12h10m-4-4 4 4-4 4" /></svg>
          <span className="logout-label">Систем гарах</span>
        </button></form>
      </aside>
      <div className="mobile-header">
        <button type="button" className="menu-toggle" aria-label="Цэс нээх" aria-haspopup="dialog"
          aria-expanded={mobileMenuOpen} aria-controls="navigation-drawer" onClick={() => setMobileMenuOpen(true)}>
          <span aria-hidden="true" /><span aria-hidden="true" /><span aria-hidden="true" />
        </button>
        <div className="brand"><span className="brand-mark"><Image src="/green-engine-icon.png" alt="" width={1254} height={1254} /></span><strong>Грийн Энжин</strong></div>
      </div>
      {mobileMenuOpen && <NavigationDrawer onClose={closeMobileMenu}>
        <div className="brand navigation-drawer-brand" aria-label="GREEN ENGINE">
          <span className="brand-mark"><Image src="/green-engine-sidebar-icon.png" alt="" width={1254} height={1254} /></span>
          <strong>GREEN ENGINE</strong>
        </div>
        <nav aria-label="Drawer навигаци">{navigation}</nav>
        <UserBlock user={me} buildLabel={BUILD_LABEL} />
        <form action="/api/auth/signout" method="post"><button className="operator-signout" type="submit">Систем гарах</button></form>
      </NavigationDrawer>}
      <nav className="mobile-bottom-nav" aria-label="Үндсэн навигаци">
        <button aria-current={view === "dashboard" ? "page" : undefined} onClick={() => changeView("dashboard")}><Icon name="dashboard" /><span>Хяналт</span></button>
        {canEdit && <button aria-current={view === "new" ? "page" : undefined} onClick={() => changeView("new")}><Icon name="plus" /><span>Шинэ</span></button>}
        {canEdit && <button aria-current={view === "preorders" ? "page" : undefined} onClick={() => changeView("preorders")}><Icon name="preorder" /><span>Урьдчилсан</span></button>}
        <button aria-current={["schedule", "reports", "users", "audit"].includes(view) ? "page" : undefined} aria-haspopup="dialog" aria-expanded={mobileMenuOpen} onClick={() => setMobileMenuOpen(true)}><Icon name="more" /><span>Бусад</span></button>
      </nav>
      <section className="workspace" data-view={view} ref={workspaceRef}>
        <header>
          <div>
            <p className="eyebrow">{dateLabel(iso()).toUpperCase()}</p>
            <h1>
              {view === "new"
                ? "Шинэ захиалга"
                : view === "schedule"
                  ? "Цагийн хуваарь"
                  : view === "reports"
                    ? "Тайлан, төлбөр"
                    : view === "users"
                      ? "Хэрэглэгчийн эрх"
                      : view === "audit"
                        ? "Үйл ажиллагааны түүх"
                      : view === "preorders"
                        ? "Урьдчилсан захиалга"
                        : "Хяналтын самбар"}
            </h1>
            <p className="page-subtitle">
              {view === "dashboard"
                ? "Өнөөдрийн захиалга, салбарын багтаамж"
                : view === "new"
                  ? "Харилцагчийн мэдээлэл болон үйлчилгээний хуваарь"
                  : view === "schedule"
                    ? "Салбар бүр өдөрт 3 захиалга"
                    : view === "reports"
                      ? "Төлбөр болон захиалгын нэгдсэн мэдээлэл"
                      : view === "users"
                        ? "Хэрэглэгчийн эрх болон бүтээгдэхүүний тохиргоо"
                        : view === "audit"
                          ? "Системд хийгдсэн өөрчлөлтийн бүртгэл"
                        : "Захиалгын өмнөх хүсэлтүүд"}
            </p>
          </div>
          {canEdit && (
            <button
              className="primary"
              onClick={() =>
                view === "preorders" ? setPreorderModalOpen(true) : openNew()
              }
            >
              {view === "preorders" ? "＋ Урьдчилсан захиалга" : "＋ Шинэ захиалга"}
            </button>
          )}
        </header>
        {notice && (
          <div
            className={
              notice.includes("амжилттай") || notice.includes("шинэчлэгдлээ") || notice.includes("буцаалаа")
                ? "notice success"
                : "notice"
            }
          >
            {notice}
            <button onClick={() => setNotice("")}>×</button>
          </div>
        )}
        {view === "dashboard" && (
          <>
            <label className="dashboard-branch">Салбар <select value={dashboardBranch} onChange={e => { dashboardBranchRef.current = e.target.value; setDashboardBranch(e.target.value); }}>
              <option value="">Бүх салбар</option>{branches.map(branch => <option key={branch} value={branch}>{branch}</option>)}
            </select></label>
            <section className="stats" aria-busy={summaryStatus === "loading"}>
              <Stat
                l="Төхөөрөмж тавиагүй"
                onClick={() => openDashboardQueue("programmed-not-installed")}
                v={summaryStatus === "loaded" && dashboardSummary ? `${dashboardSummary.installationPending}` : "—"}
                n="Программ уншуулсан"
                t="blue"
              />
              <Stat
                l="Программ суулгаагүй"
                onClick={() => openDashboardQueue("installed-not-programmed")}
                v={summaryStatus === "loaded" && dashboardSummary ? `${dashboardSummary.programmingPending}` : "—"}
                n="Төхөөрөмж тавиулсан"
                t="green"
              />
              <Stat
                l="Аль нэг ажил дутуу"
                onClick={() => openDashboardQueue("work-pending")}
                v={summaryStatus === "loaded" && dashboardSummary ? `${dashboardSummary.workPending}` : "—"}
                n="Программ эсвэл төхөөрөмжийн ажил дутуу"
                t="violet"
              />
              <Stat
                l="Урьдчилгаа төлөөгүй"
                onClick={() => openDashboardQueue("advance-unpaid")}
                v={summaryStatus === "loaded" && typeof dashboardSummary?.advanceUnpaid === "number"
                  ? `${dashboardSummary.advanceUnpaid}` : "—"}
                n={<>
                  Төлбөрийн үлдэгдэлтэй: {summaryStatus === "loaded" && typeof dashboardSummary?.outstandingCount === "number"
                    ? `${dashboardSummary.outstandingCount} машин` : "—"}
                  <br />
                  Нийт үлдэгдэл: {summaryStatus === "loaded" && typeof dashboardSummary?.outstandingBalance === "number"
                    ? `${money.format(dashboardSummary.outstandingBalance)}₮` : "—"}
                </>}
                t="amber"
              />
            </section>
            {(summaryStatus === "idle" || summaryStatus === "loading") &&
              <p role="status">Хураангуйг ачаалж байна...</p>}
            {summaryStatus === "error" &&
              <ResourceNotice message="Хураангуйг ачаалж чадсангүй." onRetry={() => void loadDashboardSummary()} />}
            <section className="dashboard-grid">
              <div className="panel wide" id="dashboard-bookings">
                <div className="panel-head">
                  <div>
                    <h2>Захиалгын бүртгэл</h2>
                    <p>Хуваарь болон төлбөрийн нэгдсэн мэдээлэл</p>
                  </div>
                  <BookingFilters search={search} onSearch={setSearch}
                    service={serviceFilter} onService={setServiceFilter}
                    payment={paymentFilter} onPayment={setPaymentFilter}
                    count={visible.length} loadedCount={dashboardQueue ? queueBookings.length : bookings.length} />
                </div>
                {dashboardQueue && <div className="dashboard-queue-notice">
                  <span>{dashboardQueue === "installed-not-programmed" ? "Программ суулгаагүй" : dashboardQueue === "programmed-not-installed" ? "Төхөөрөмж тавиагүй" : dashboardQueue === "work-pending" ? "Аль нэг ажил дутуу" : "Урьдчилгаа төлөөгүй"}</span>
                  <button onClick={() => setDashboardQueue("")}>Шүүлтүүр арилгах</button>
                  {queueStatus === "loading" && <p role="status">Захиалгыг ачаалж байна...</p>}
                  {queueStatus === "error" && <ResourceNotice message="Захиалгыг ачаалж чадсангүй." onRetry={() => setQueueRetry(value => value + 1)} />}
                </div>}
                <BookingTable
                  onDelete={removeBooking}
                  onReturn={b => { setReturnError(""); setReturnTarget(b); }}
                  returnEnabled={me?.operations0015Enabled === true}
                  onNotes={b => setNoteTarget({ kind: "bookings", id: b.id, label: `${b.bookingNo} · ${b.customer}` })}
                  onProcess={setProcessBooking}
                  role={me?.role}
                  rows={visible}
                  sort={bookingSort}
                  onSort={(key) => setBookingSort((current) => nextSort(current, key))}
                  onEdit={setEditing}
                  onComplete={setPaymentTarget}
                  loading={dashboardStatus === "loading"}
                />
              </div>
            </section>
            <MultiServiceOrdersPanel mode="dashboard" branch={dashboardBranch} onChange={()=>void refreshAfterServiceMutation()} />
          </>
        )}
        {view === "new" && (
          <MultiServicePanel key={pendingPreorderId ? `preorder-${pendingPreorderId}` : "new"} mode="quote" initialBooking={form} onCreated={bookingNo=>{setForm(emptyForm());setNotice(`${bookingNo} амжилттай бүртгэгдлээ.`);setView("dashboard");void reload();}} legacy={
          <section className="form-layout">
            <form className="booking-form" onSubmit={submit}>
              <Form n="1" title="Автомашины мэдээлэл">
                <div className="fields two">
                  <Field label="Улсын дугаар *">
                    <input
                      required
                      autoCapitalize="characters"
                      spellCheck={false}
                      value={form.plate}
                      onChange={(e) =>
                        vehicleLookup.changePlate(e.target.value)
                      }
                    />
                  </Field>
                  <Field label="Марк, загвар *">
                    <input
                      required
                      value={form.vehicle}
                      onChange={(e) =>
                        setForm({ ...form, vehicle: e.target.value })
                      }
                    />
                  </Field>
                  <Field label="Үйлдвэрлэсэн он *">
                    <input required maxLength={4} type="number" inputMode="numeric" min="1950" max={new Date().getFullYear() + 1} value={form.manufactureYear} onChange={(e) => setForm({ ...form, manufactureYear: e.target.value })} />
                  </Field>
                </div>
                {vehicleLookup.message&&<p className="form-hint" role="status">{vehicleLookup.message}</p>}
                {duplicateCheck?.phoneMatch && <DuplicateNotice>⚠ {"Энэ утасны дугаараар өмнө бүртгэл байна."}<small>{duplicateCheck.phoneMatch.customer} · {duplicateCheck.phoneMatch.plate || "Улсын дугааргүй"} · Сүүлд {duplicateCheck.phoneMatch.latestBookingDate}</small></DuplicateNotice>}
                {duplicateCheck?.plateHistory && !duplicateCheck.exactDuplicate && <DuplicateNotice>⚠ {duplicateCheck.activeBooking ? "Энэ автомашинд идэвхтэй захиалга байна." : "Энэ автомашин өмнө бүртгэгдсэн байна."}<small>{duplicateCheck.activeBooking ? `${duplicateCheck.activeBooking.bookingNo} · ${duplicateCheck.activeBooking.branch} · ${duplicateCheck.activeBooking.bookingDate} · ${duplicateCheck.activeBooking.bookingTime}` : `${duplicateCheck.plateHistory.vehicle} · ${duplicateCheck.plateHistory.manufactureYear || "Он тодорхойгүй"} · ${duplicateCheck.plateHistory.bookingNo}`}</small></DuplicateNotice>}
                {duplicateCheck?.exactDuplicate && <DuplicateNotice error>⚠ Энэ автомашин тухайн өдөр, цагт аль хэдийн бүртгэгдсэн байна.</DuplicateNotice>}
              </Form>
              <Form n="2" title="Харилцагчийн мэдээлэл">
                <div className="fields two">
                  <Field label="Овог, нэр *">
                    <input
                      required
                      value={form.customer}
                      onChange={(e) =>
                        setForm({ ...form, customer: e.target.value })
                      }
                    />
                  </Field>
                  <Field label="Утасны дугаар *">
                    <input
                      required
                      type="tel"
                      inputMode="tel"
                      autoComplete="tel"
                      value={form.phone}
                      onChange={(e) =>
                        setForm({ ...form, phone: e.target.value })
                      }
                    />
                  </Field>
                </div>
              </Form>
              <Form n="3" title="Салбар ба хуваарь">
                <div className="fields three">
                  <Field label="Салбар">
                    <select
                      value={form.branch}
                      onChange={(e) =>
                        setForm({ ...form, branch: e.target.value })
                      }
                    >
                      {branches.map((b) => (
                        <option key={b}>{b}</option>
                      ))}
                    </select>
                  </Field>
                  <Field label="Өдөр">
                    <input
                      type="date"
                      min={iso()}
                      value={form.date}
                      onChange={(e) =>
                        setForm({ ...form, date: e.target.value })
                      }
                    />
                  </Field>
                  <Field label="Ирэх цаг">
                    <input
                      type="time"
                      value={form.time}
                      onChange={(e) =>
                        setForm({ ...form, time: e.target.value })
                      }
                    />
                  </Field>
                </div>
                <p className="form-hint">
                  {(() => {
                    const count = bookings.filter((b) => b.branch === form.branch && b.date === form.date && isActiveBooking(b)).length + mixedLpgCount(form.branch,form.date);
                    return count >= BOOKING_CAPACITY ? "Энэ өдөр захиалга дүүрсэн байна." : `${BOOKING_CAPACITY - count} орон тоо үлдсэн`;
                  })()}
                </p>
              </Form>
              <Form n="4" title="Үнийн мэдээлэл">
                <div className="fields three">
                  <Field label="Бүтээгдэхүүн *">
                    {productsStatus === "error" && <ResourceNotice message="Бүтээгдэхүүнийг ачаалж чадсангүй." onRetry={() => void loadProducts()} />}
                    {productsStatus === "loading" && products.length > 0 && <small className="form-hint" role="status">Шинэчилж байна...</small>}
                    <select
                      required
                      disabled={productsStatus !== "loaded" && products.length === 0}
                      value={form.productId}
                      onChange={(e) => {
                        const p = products.find(
                          (x) => x.id === Number(e.target.value),
                        );
                        setForm({
                          ...form,
                          productId: e.target.value,
                          totalPrice: p ? String(p.price) : "",
                        });
                      }}
                    >
                      <option value="">{products.length === 0 && productsStatus === "idle" ? "Бүтээгдэхүүн бэлдэж байна..." : products.length === 0 && productsStatus === "loading" ? "Бүтээгдэхүүн ачаалж байна..." : "Сонгоно уу"}</option>
                      {products
                        .filter((p) => p.active)
                        .map((p) => (
                          <option key={p.id} value={p.id}>
                            {p.name} — {money.format(p.price)}₮
                          </option>
                        ))}
                    </select>
                  </Field>
                  <Field label="Нийт үнэ">
                    <input
                      readOnly
                      value={
                        form.totalPrice
                          ? `${money.format(Number(form.totalPrice))}₮`
                          : "Бүтээгдэхүүн сонгоно уу"
                      }
                    />
                  </Field>
                  <Field label="Урьдчилгаа">
                    <input
                      type="number"
                      inputMode="numeric"
                      min="0"
                      max={form.totalPrice || undefined}
                      value={form.advance}
                      onChange={(e) =>
                        setForm({ ...form, advance: e.target.value })
                      }
                    />
                  </Field>
                </div>
                <div className="fields two">
                  <Field label="Үлдэгдэл">
                    <input
                      readOnly
                      value={`${money.format(Math.max(0, Number(form.totalPrice) - Number(form.advance)))}₮`}
                    />
                  </Field>
                  <Field label="Нэмэлт мэдээлэл">
                    <input
                      value={form.receipt}
                      onChange={(e) =>
                        setForm({ ...form, receipt: e.target.value })
                      }
                    />
                  </Field>
                </div>
              </Form>
              <div className="form-actions">
                <button
                  type="button"
                  className="cancel"
                  onClick={() => changeView("dashboard")}
                >
                  Цуцлах
                </button>
                <button className="primary" disabled={submitting}>{submitting ? "Хадгалж байна..." : "Захиалга баталгаажуулах"}</button>
              </div>
            </form>
            <aside className="summary-card">
              <p className="eyebrow">ЗАХИАЛГЫН ХУРААНГУЙ</p>
              <h3>{form.vehicle || "Автомашины загвар"}</h3>
              <p>{form.plate || "Улсын дугаар"}</p>
              <hr />
              <dl>
                <div>
                  <dt>Бүтээгдэхүүн</dt>
                  <dd>
                    {products.find((p) => p.id === Number(form.productId))
                      ?.name || "Сонгоогүй"}
                  </dd>
                </div>
                <div>
                  <dt>Салбар</dt>
                  <dd>{form.branch}</dd>
                </div>
                <div>
                  <dt>Хуваарь</dt>
                  <dd>
                    {form.date} · {form.time}
                  </dd>
                </div>
                <div>
                  <dt>Нийт үнэ</dt>
                  <dd>{money.format(Number(form.totalPrice) || 0)}₮</dd>
                </div>
                <div>
                  <dt>Урьдчилгаа</dt>
                  <dd>{money.format(Number(form.advance) || 0)}₮</dd>
                </div>
                <div className="balance-line">
                  <dt>Үлдэгдэл</dt>
                  <dd>
                    {money.format(
                      Math.max(
                        0,
                        Number(form.totalPrice) - Number(form.advance),
                      ),
                    )}
                    ₮
                  </dd>
                </div>
              </dl>
            </aside>
          </section>} disabled={!!pendingPreorderId || !canEdit} />
        )}
        {view === "schedule" && (
          <section className="panel schedule-board">
            <div className="panel-head">
              <div>
                <h2>{dateLabel(weekStart)}-с эхлэх 7 хоног</h2>
                <p>Салбар бүр өдөрт 3 захиалга</p>
              </div>
              <div className="week-nav">
                <button onClick={() => setWeekStart(addDays(weekStart, -7))}>
                  ← Өмнөх
                </button>
                <button onClick={() => setWeekStart(iso())}>Өнөөдөр</button>
                <button onClick={() => setWeekStart(addDays(weekStart, 7))}>
                  Дараах →
                </button>
              </div>
            </div>
            <div className="calendar-seven">
              {Array.from({ length: 7 }, (_, i) => addDays(weekStart, i)).map(
                (date) => (
                  <div className="calendar-day" key={date}>
                    <h3>{dateLabel(date)}</h3>
                    {branches.map((branch) => {
                      const branchBookings = bookings.filter((x) => x.date === date && x.branch === branch && isActiveBooking(x));
                      const occupied=branchBookings.length+mixedLpgCount(branch,date);
                      return <div key={branch}>
                        <div className="schedule-branch-head">
                          <b>{branch}</b>
                          <span className={occupied >= BOOKING_CAPACITY ? "busy-dot" : "free-dot"}>
                            {occupied}/{BOOKING_CAPACITY}
                          </span>
                        </div>
                        {branchBookings.map((b) => (
                          <ScheduleBookingCard
                            key={b.id}
                            booking={b}
                            canEdit={canEdit}
                            onAction={() => canEdit ? setEditing(b) : setProcessBooking(b)}
                          />
                        ))}
                        {occupied < BOOKING_CAPACITY && (
                          <button className="day-free" onClick={() => openNew(date, branch)}>
                            <span>＋ Захиалга авах</span><small>{BOOKING_CAPACITY - occupied} орон тоо үлдсэн</small>
                          </button>
                        )}
                      </div>;
                    })}
                  </div>
                ),
              )}
            </div>
          </section>
        )}
        {view === "schedule" && <MultiServiceOrdersPanel mode="schedule" from={weekStart} to={addDays(weekStart,6)} onChange={()=>void refreshAfterServiceMutation()} />}
        {canEdit && <ReportsView active={view === "reports"} />}
        {canEdit && view === "reports" && <MultiServiceOrdersPanel mode="reports" />}
        {view === "audit" && <AuditLogView />}
        {view === "users" && (
          <section className="users-layout">
            {usersStatus === "error" && <ResourceNotice message="Хэрэглэгчийн мэдээллийг ачаалж чадсангүй." onRetry={loadUsers} />}
            {usersStatus === "loading" && users.length === 0 && <SectionLoading message="Хэрэглэгчийн мэдээлэл ачаалж байна..." />}
            <form className="panel user-form" onSubmit={saveUser}>
              <div className="panel-head">
                <div>
                  <h2>Хэрэглэгч нэмэх</h2>
                  <p>Имэйл, password болон эрх онооно</p>
                </div>
              </div>
              <div className="user-form-body">
                <Field label="Имэйл хаяг">
                  <input
                    type="email"
                    required
                    value={userEmail}
                    onChange={(e) => setUserEmail(e.target.value)}
                    placeholder="name@email.com"
                  />
                </Field>
                <Field label="Password">
                  <input
                    type="password"
                    required
                    minLength={8}
                    value={userPassword}
                    onChange={(e) => setUserPassword(e.target.value)}
                    placeholder="Хамгийн багадаа 8 тэмдэгт"
                  />
                </Field>
                <Field label="Хэрэглэгчийн эрх">
                  <select
                    value={userRole}
                    onChange={(e) => setUserRole(e.target.value as Role)}
                  >
                    <option value="operator">Захиалгын оператор</option>
                    <option value="mechanic">Механик</option>
                    <option value="admin">Админ</option>
                  </select>
                </Field>
                <button className="primary">Эрх нэмэх</button>
              </div>
            </form>
            <div className="panel">
              <div className="panel-head">
                <div>
                  <h2>Бүртгэлтэй хэрэглэгчид</h2>
                  <p>Админ хэрэглэгчдийн эрхийг эндээс удирдана</p>
                </div>
              </div>
              <div className="user-list">
                {users.map((u) => (
                  <div className="user-row" key={`${u.id}-${u.email}`}>
                    <div>
                      <b>{u.email}</b>
                      <small>{u.protected ? "Үндсэн админ" : "Ажилтан"}</small>
                    </div>
                    <select
                      disabled={u.protected}
                      value={u.role}
                      onChange={(e) =>
                        changeUser(u.id, { role: e.target.value })
                      }
                    >
                      <option value="admin">Админ</option>
                      <option value="operator">Оператор</option>
                      <option value="mechanic">Механик</option>
                    </select>
                    <button
                      disabled={u.protected}
                      className={u.active ? "deactivate" : "activate"}
                      onClick={() => changeUser(u.id, { active: !u.active })}
                    >
                      {u.active ? "Идэвхгүй болгох" : "Идэвхжүүлэх"}
                    </button>
                  </div>
                ))}
              </div>
            </div>
          </section>
        )}
        {view === "users" && me?.role === "admin" && <MultiServicePanel mode="admin" />}
        {view === "users" && (
          <section className="product-admin">
            <form className="panel product-form" onSubmit={saveProduct}>
              <div className="panel-head">
                <div>
                  <h2>Бүтээгдэхүүн нэмэх</h2>
                  <p>Захиалгад сонгох бүтээгдэхүүн, үндсэн үнэ</p>
                </div>
              </div>
              <div className="product-form-body">
                <Field label="Бүтээгдэхүүний нэр">
                  <input
                    required
                    value={productName}
                    onChange={(e) => setProductName(e.target.value)}
                    placeholder="Жишээ: 4 цилиндр газан систем"
                  />
                </Field>
                <Field label="Үнийн дүн">
                  <input
                    required
                    type="number"
                    min="1"
                    value={productPrice}
                    onChange={(e) => setProductPrice(e.target.value)}
                    placeholder="0"
                  />
                </Field>
                <button className="primary">Бүтээгдэхүүн бүртгэх</button>
              </div>
            </form>
            <div className="panel">
              <div className="panel-head">
                <div>
                  <h2>Бүтээгдэхүүний бүртгэл</h2>
                  <p>Нэр, үнэ болон захиалгад харагдах төлөв</p>
                </div>
              </div>
              <div className="product-list">
                {productsStatus === "loading" && products.length > 0 && (
                  <small className="form-hint" role="status">Шинэчилж байна...</small>
                )}
                {productsStatus === "loading" && products.length === 0 && (
                  <div role="status" aria-live="polite">
                    <div className="empty">Бүтээгдэхүүний мэдээлэл ачаалж байна...</div>
                    {[0, 1, 2].map((row) => (
                      <div className="product-row product-row-skeleton" key={row} aria-hidden="true">
                        <div />
                        <div />
                        <div />
                        <div />
                      </div>
                    ))}
                  </div>
                )}
                {productsStatus === "error" && (
                  <ResourceNotice message="Бүтээгдэхүүний мэдээллийг ачаалж чадсангүй." onRetry={() => void loadProducts()} />
                )}
                {productsStatus === "loaded" && products.length === 0 && (
                  <div className="empty">Бүтээгдэхүүн бүртгэлгүй байна.</div>
                )}
                {products.map((p) => (
                  <div className="product-row" key={p.id}>
                    <input
                      aria-label="Бүтээгдэхүүний нэр"
                      defaultValue={p.name}
                      onBlur={(e) => {
                        if (e.target.value.trim() !== p.name)
                          changeProduct(p.id, { name: e.target.value });
                      }}
                    />
                    <input
                      aria-label="Үнийн дүн"
                      type="number"
                      min="1"
                      defaultValue={p.price}
                      onBlur={(e) => {
                        if (Number(e.target.value) !== p.price)
                          changeProduct(p.id, {
                            price: Number(e.target.value),
                          });
                      }}
                    />
                    <span>{money.format(p.price)}₮</span>
                    <button
                      className={p.active ? "deactivate" : "activate"}
                      onClick={() => changeProduct(p.id, { active: !p.active })}
                    >
                      {p.active ? "Идэвхгүй болгох" : "Идэвхжүүлэх"}
                    </button>
                  </div>
                ))}
              </div>
            </div>
          </section>
        )}
        {view === "preorders" && (
          <section className="panel preorder-panel">
            {preordersStatus === "error" && <ResourceNotice message="Урьдчилсан захиалгыг ачаалж чадсангүй." onRetry={loadPreOrders} />}
            {preordersStatus === "loading" && preOrders.length > 0 && <small className="form-hint" role="status">Шинэчилж байна...</small>}
            <div className="panel-head">
              <div>
                <h2>Урьдчилсан захиалга</h2>
                <p>Захиалгын өмнөх хүсэлтүүд</p>
              </div>
            </div>
            <div className="preorder-filters">
              <input
                aria-label="Урьдчилсан захиалга хайх"
                value={preorderSearch}
                onChange={(e) => setPreorderSearch(e.target.value)}
                placeholder="Нэр, утас, улсын дугаар..."
              />
              <select
                aria-label="Төлөвөөр шүүх"
                value={preorderStatusFilter}
                onChange={(e) =>
                  setPreorderStatusFilter(e.target.value as PreorderFilter)
                }
              >
                <option value="active">Идэвхтэй</option>
                <option value="cancelled">Цуцлагдсан</option>
                <option value="all">Бүгд</option>
              </select>
              <select
                aria-label="Эх сурвалжаар шүүх"
                value={preorderSourceFilter}
                onChange={(e) => setPreorderSourceFilter(e.target.value)}
              >
                <option value="">Бүх эх сурвалж</option>
                <option value="facebook">Facebook</option>
                <option value="website">Website</option>
                <option value="manual">Гараар</option>
              </select>
            </div>
            {preordersStatus === "loading" && preOrders.length === 0 ? (
              <SectionLoading message="Урьдчилсан захиалга ачаалж байна..." />
            ) : preordersStatus !== "loaded" && preOrders.length === 0 ? null
            : preOrders.length === 0 ? (
              <div className="preorder-empty">
                <strong>Урьдчилсан захиалга алга</strong>
                <button className="primary" onClick={() => setPreorderModalOpen(true)}>
                  ＋ Урьдчилсан захиалга
                </button>
              </div>
            ) : visiblePreorders.length === 0 ? (
              <div className="empty">Таны хайлттай тохирох захиалга алга.</div>
            ) : (
              <div className="preorder-table-wrap">
                <table className="preorder-table">
                  <thead>
                    <tr>
                      <th>Нэр</th>
                      <th>Автомашин</th>
                      <th>Утас</th>
                      <th>Эх сурвалж</th>
                      <th>Огноо</th>
                      <th>Төлөв</th>
                      <th>ТЭМДЭГЛЭЛ</th>
                      <th>Үйлдэл</th>
                    </tr>
                  </thead>
                  <tbody>
                    {visiblePreorders.map((item) => {
                      const status = operationalPreorderStatus(item);
                      return (
                        <tr key={item.id}>
                          <td data-label="Нэр"><b>{item.customer}</b></td>
                          <td data-label="Автомашин"><b>{item.vehicle}</b><small className={item.plate ? "preorder-plate" : undefined}>{item.plate || "Улсын дугааргүй"}</small><input className="year-inline" disabled={!canEdit || status !== "new"} aria-label={`${item.customer} Үйлдвэрлэсэн он`} required maxLength={4} type="number" inputMode="numeric" min="1950" max={new Date().getFullYear() + 1} defaultValue={item.manufactureYear || ""} placeholder="Үйлдвэрлэсэн он" onBlur={(e) => { if (e.target.value !== String(item.manufactureYear || "")) updatePreorderYear(item.id, e.target.value); }} /></td>
                          <td data-label="Утас"><b>{item.phone}</b></td>
                          <td data-label="Эх сурвалж"><span className={`source-badge source-${item.source}`}>{preorderSource(item.source)}</span></td>
                          <td data-label="Огноо"><span className="preorder-date">{preorderDate(item.createdAt)}</span></td>
                          <td data-label="Төлөв"><span className={`status-badge status-${status}`}>{status === "new" ? "Шинэ" : status === "cancelled" ? "Цуцлагдсан" : "Тодорхойгүй"}</span></td>
                          <td data-label="Тэмдэглэл"><NotePreview summary={item} editable={canEdit} onOpen={() => setNoteTarget({ kind: "preorders", id: item.id, label: `PRE-${item.id} · ${item.customer}` })} /></td>
                          <td data-label="Үйлдэл">
                            {canEdit && status === "new" && (
                              <div className="preorder-actions">
                                <button className="primary preorder-convert" onClick={() => convertPreorder(item)}>Үндсэн захиалга болгох</button>
                                <button className="cancel preorder-cancel" onClick={() => { setPreorderCancelError(""); setPreorderToCancel(item); }}>Цуцлах</button>
                              </div>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        )}
      </section>
      {preorderToCancel && (
        <PreorderCancelDialog
          customer={preorderToCancel.customer}
          saving={cancellingPreorder}
          error={preorderCancelError}
          onClose={() => { if (!preorderCancelRequestRef.current) setPreorderToCancel(null); }}
          onConfirm={cancelPreorder}
        />
      )}
      {preorderModalOpen && (
        <div className="modal-backdrop" onMouseDown={() => setPreorderModalOpen(false)}>
          <form className="modal preorder-modal" onSubmit={createPreorder} onMouseDown={(e) => e.stopPropagation()}>
            <div className="modal-heading">
              <div><p className="eyebrow">ШИНЭ ХҮСЭЛТ</p><h2>Урьдчилсан захиалга</h2></div>
              <button type="button" className="modal-close" aria-label="Хаах" onClick={() => setPreorderModalOpen(false)}>×</button>
            </div>
            <p className="modal-copy">Харилцагчийн мэдээллийг бүртгээд дараа нь үндсэн захиалга болгон хөрвүүлнэ.</p>
            <div className="fields two">
              <Field label="Нэр"><input required value={preorderForm.customer} onChange={(e) => setPreorderForm({ ...preorderForm, customer: e.target.value })} /></Field>
              <Field label="Утас"><input required type="tel" inputMode="tel" autoComplete="tel" value={preorderForm.phone} onChange={(e) => setPreorderForm({ ...preorderForm, phone: e.target.value })} /></Field>
              <Field label="Автомашин"><input required value={preorderForm.vehicle} onChange={(e) => setPreorderForm({ ...preorderForm, vehicle: e.target.value })} /></Field>
              <Field label="Улсын дугаар"><input autoCapitalize="characters" spellCheck={false} value={preorderForm.plate} onChange={(e) => setPreorderForm({ ...preorderForm, plate: e.target.value.toUpperCase() })} /></Field>
              <Field label="Үйлдвэрлэсэн он *"><input required maxLength={4} type="number" inputMode="numeric" min="1950" max={new Date().getFullYear() + 1} value={preorderForm.manufactureYear} onChange={(e) => setPreorderForm({ ...preorderForm, manufactureYear: e.target.value })} /></Field>
            </div>
            {preorderDuplicateCheck?.phoneMatch && <DuplicateNotice>⚠ Энэ утасны дугаараар өмнө бүртгэл байна.</DuplicateNotice>}
            {preorderDuplicateCheck?.plateHistory && <DuplicateNotice>⚠ Энэ автомашин өмнө бүртгэгдсэн байна.<small>{preorderDuplicateCheck.plateHistory.vehicle} · {preorderDuplicateCheck.plateHistory.bookingNo}</small></DuplicateNotice>}
            <Field label="Нэмэлт мэдээлэл"><textarea rows={3} value={preorderForm.note} onChange={(e) => setPreorderForm({ ...preorderForm, note: e.target.value })} /></Field>
            <div className="form-actions"><button type="button" className="cancel" onClick={() => setPreorderModalOpen(false)}>Цуцлах</button><button className="primary" type="submit">Урьдчилсан захиалга бүртгэх</button></div>
          </form>
        </div>
      )}
      {noteTarget && <NoteHistory key={`${noteTarget.kind}-${noteTarget.id}`} target={noteTarget} editable={canEdit} deleteEnabled={canEdit && me?.operations0015Enabled === true} onClose={() => setNoteTarget(null)} onUpdated={summary => {
        if (noteTarget.kind === "bookings") setBookings(rows => rows.map(row => row.id === noteTarget.id ? { ...row, ...summary } : row));
        else setPreOrders(rows => rows.map(row => row.id === noteTarget.id ? { ...row, ...summary } : row));
      }} />}
      {returnTarget && <ReturnToPreorderDialog booking={returnTarget} saving={returnBusy} error={returnError}
        onClose={() => { if (!returnRequestRef.current) setReturnTarget(null); }} onConfirm={confirmReturn} />}
      {processBooking && <ServiceProcess initial={processBooking} editable={me?.role === "admin" || me?.role === "operator"} onClose={() => setProcessBooking(null)} onUpdated={updated => { setBookings(items => items.map(item => item.id === updated.id ? { ...item, ...updated } : item)); void loadDashboardSummary(); }} />}
      {paymentTarget && <PaymentDialog key={paymentTarget.id} booking={paymentTarget} onClose={() => setPaymentTarget(null)} onPaid={updated => {
        setBookings(items => items.map(item => item.id === updated.id ? { ...item, ...updated } : item));
        void loadDashboardSummary();
        setNotice("Төлбөр амжилттай бүртгэгдлээ.");
      }} />}
      {editing && (
        <EditModal
          booking={editing}
          onProcess={() => { setProcessBooking(editing); setEditing(null); }}
          onClose={() => setEditing(null)}
          onSave={update}
          saving={updatingBookingId === editing.id}
        />
      )}
    </main>
  );
}

function SectionLoading({ message }: { message: string }) {
  return <div role="status" aria-live="polite"><div className="empty">{message}</div><div className="mobile-loading-cards" aria-hidden="true">{[0, 1, 2].map((row) => <div className="mobile-loading-card" key={row}><i /><i /><i /></div>)}</div></div>;
}

function PreorderCancelDialog({ customer, saving, error, onClose, onConfirm }: {
  customer: string;
  saving: boolean;
  error: string;
  onClose: () => void;
  onConfirm: () => void;
}) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = dialogRef.current;
    dialog?.showModal();
    return () => dialog?.close();
  }, []);
  return (
    <dialog ref={dialogRef} className="modal preorder-cancel-dialog" aria-labelledby="preorder-cancel-title" aria-describedby="preorder-cancel-customer" onCancel={(event) => { event.preventDefault(); if (!saving) onClose(); }}>
      <form onSubmit={(event) => { event.preventDefault(); onConfirm(); }}>
        <h2 id="preorder-cancel-title">Энэ урьдчилсан захиалгыг цуцлах уу?</h2>
        <p id="preorder-cancel-customer" className="modal-copy">{customer}</p>
        {error && <p role="alert">{error}</p>}
        <div className="form-actions">
          <button autoFocus type="button" className="cancel" disabled={saving} onClick={onClose}>Болих</button>
          <button type="submit" className="primary preorder-cancel-confirm" disabled={saving}>{saving ? "Цуцалж байна..." : "Цуцлах"}</button>
        </div>
      </form>
    </dialog>
  );
}

function ReturnToPreorderDialog({ booking, saving, error, onClose, onConfirm }: {
  booking: Booking; saving: boolean; error: string; onClose: () => void; onConfirm: () => void;
}) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  useEffect(() => { const dialog = dialogRef.current; dialog?.showModal(); return () => dialog?.close(); }, []);
  return <dialog ref={dialogRef} className="modal preorder-cancel-dialog" aria-labelledby="return-preorder-title"
    onCancel={event => { event.preventDefault(); if (!saving) onClose(); }}>
    <form onSubmit={event => { event.preventDefault(); onConfirm(); }}>
      <h2 id="return-preorder-title">Урьдчилсан захиалга руу буцаах уу?</h2>
      <p className="modal-copy">Энэ захиалга үндсэн захиалгын жагсаалтаас хасагдаж, Урьдчилсан захиалга хэсэгт дахин орно.</p>
      <dl className="return-details"><div><dt>Харилцагч</dt><dd>{booking.customer}</dd></div>
        <div><dt>Утас</dt><dd>{booking.phone}</dd></div><div><dt>Автомашин</dt><dd>{booking.vehicle}</dd></div>
        <div><dt>Улсын дугаар</dt><dd>{booking.plate}</dd></div>
        <div><dt>Одоогийн товлол</dt><dd>{booking.branch} · {booking.date} · {booking.time}</dd></div></dl>
      {error && <p role="alert" className="error">{error}</p>}
      <div className="form-actions"><button type="button" autoFocus className="cancel" disabled={saving} onClick={onClose}>Болих</button>
        <button type="submit" className="primary" disabled={saving}>{saving ? "Буцааж байна…" : "Урьдчилсан руу буцаах"}</button></div>
    </form>
  </dialog>;
}

function BootScreen() {
  return (
    <main className="boot-screen">
      <div className="brand-mark"><Image src="/green-engine-icon.png" alt="Green Engine" width={1254} height={1254} /></div>
      <strong>Грийн Энжин</strong>
      <span>Системийг ачаалж байна...</span>
      <i className="loading-spinner" aria-hidden="true" />
    </main>
  );
}

function AppLoadError({ onRetry }: { onRetry: () => void }) {
  return (
    <main className="boot-screen">
      <div className="brand-mark"><Image src="/green-engine-icon.png" alt="Green Engine" width={1254} height={1254} /></div>
      <strong>Грийн Энжин</strong>
      <span>Мэдээлэл ачаалж чадсангүй. Дахин оролдоно уу.</span>
      <button className="primary" onClick={onRetry}>Дахин оролдох</button>
    </main>
  );
}

function UserBlock({ user, buildLabel }: { user: { name: string; email: string; role: Role } | null; buildLabel?: string }) {
  const displayName = user?.name && !user.name.includes("@") ? user.name : user?.email?.split("@")[0].replace(/[._-]+/g, " ");
  return (
    <div className="operator">
      <small className="operator-label">НЭВТЭРСЭН ХЭРЭГЛЭГЧ</small>
      <div className="operator-head">
        <div className="avatar" role="img" aria-label={`${displayName || ""} · ${user ? roleLabel(user.role) : ""}`} title={`${displayName || ""} · ${user ? roleLabel(user.role) : ""}`}>{displayName?.[0]?.toUpperCase()}</div>
        <div className="operator-meta">
          <b>{displayName}</b>
          <small>{user ? roleLabel(user.role) : ""}</small>
        </div>
      </div>
      {buildLabel && <small className="build-meta">{buildLabel}</small>}
    </div>
  );
}

function Nav({
  children,
  i,
  a,
  on,
}: {
  children: string;
  i: IconName;
  a: boolean;
  on: () => void;
}) {
  return (
    <button type="button" className={a ? "active" : ""} onClick={on} aria-label={children} aria-current={a ? "page" : undefined} data-tooltip={children}>
      <span className="nav-symbol"><Icon name={i} /></span>
      <span className="nav-label">{children}</span>
    </button>
  );
}
type IconName = "dashboard" | "plus" | "preorder" | "calendar" | "chart" | "settings" | "history" | "more";
function Icon({ name }: { name: IconName }) {
  const paths: Record<IconName, React.ReactNode> = {
    more: <><path d="M4 6h16M4 12h16M4 18h16" /></>,
    dashboard: <><rect x="3" y="3" width="7" height="7" rx="1" /><rect x="14" y="3" width="7" height="7" rx="1" /><rect x="3" y="14" width="7" height="7" rx="1" /><rect x="14" y="14" width="7" height="7" rx="1" /></>,
    plus: <><path d="M12 5v14M5 12h14" /></>,
    preorder: <><circle cx="12" cy="12" r="8.5" /><path d="M12 7v5l3 2" /></>,
    calendar: <><rect x="3" y="4.5" width="18" height="16" rx="2" /><path d="M7 3v3M17 3v3M3 9h18" /></>,
    chart: <><path d="M4 19V5M4 19h17" /><path d="m7 15 4-4 3 2 5-6" /></>,
    settings: <><path d="M12 8.5a3.5 3.5 0 1 0 0 7 3.5 3.5 0 0 0 0-7Z" /><path d="m19.4 15 .1.1a2 2 0 0 1-2.8 2.8l-.1-.1a2 2 0 0 0-3.4 1.4v.2a2 2 0 0 1-4 0v-.2a2 2 0 0 0-3.4-1.4l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1A2 2 0 0 0 3.6 12a2 2 0 0 0-.6-1.4l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1A2 2 0 0 0 9.2 6.4h.2a2 2 0 0 0 0-4 2 2 0 0 1 4 0v.2a2 2 0 0 0 1.4 3.4h.1a2 2 0 0 0 1.4-.6l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a2 2 0 0 0 1.4 3.4h.2a2 2 0 0 1 0 4h-.2a2 2 0 0 0-1.1.4Z" /></>,
    history: <><path d="M4 12a8 8 0 1 0 2.3-5.7L4 8.5" /><path d="M4 4v4.5h4.5M12 8v4l2.5 1.5" /></>,
  };
  return <svg className="nav-icon" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">{paths[name]}</svg>;
}
function Stat({ l, v, n, t, onClick }: { l: string; v: string; n: React.ReactNode; t: string; onClick?: () => void }) {
  return (
    <article className={`stat ${t}`}>
      {onClick && <button className="stat-link" aria-label={`${l} захиалгуудыг харах`} onClick={onClick} />}
      <div className="stat-row">
        <p>{l}</p>
        <strong>{v}</strong>
      </div>
      <small>{n}</small>
    </article>
  );
}
function Form({
  n,
  title,
  children,
}: {
  n: string;
  title: string;
  children: React.ReactNode;
}) {
  return (
    <div className="form-section">
      <div className="section-number">{n}</div>
      <div className="section-body">
        <h2>{title}</h2>
        {children}
      </div>
    </div>
  );
}
function Field({
  label,
  children,
}: {
  label: string;
  children: React.ReactNode;
}) {
  return (
    <label>
      {label}
      {children}
    </label>
  );
}
function DuplicateNotice({ children, error = false }: { children: React.ReactNode; error?: boolean }) {
  return <div className={`duplicate-notice${error ? " error" : ""}`}>{children}</div>;
}
function ResourceNotice({ message, onRetry }: { message: string; onRetry: () => void }) {
  return <div className="resource-notice"><span>{message}</span><button className="soft" onClick={onRetry}>Дахин оролдох</button></div>;
}
const auditActionLabels: Record<string, string> = {
  "booking.note.added": "Захиалгад тэмдэглэл нэмсэн",
  "preorder.note.added": "Урьдчилсан захиалгад тэмдэглэл нэмсэн",
  "booking.visit.created": "Ирэлт бүртгэсэн",
  "booking.visit.updated": "Ирэлт зассан",
  "booking.visit.deleted": "Ирэлт устгасан",
  "booking.handover.completed": "Хүлээлгэн өгөх дууссан",
  "booking.handover.reverted": "Хүлээлгэн өгөх буцаасан",
  "booking.installation.completed": "Суурилуулалт дууссан",
  "booking.installation.reverted": "Суурилуулалт буцаасан",
  "booking.programming.completed": "Программ дууссан",
  "booking.programming.reverted": "Программ буцаасан",
  "booking.created": "Захиалга үүсгэсэн",
  "booking.updated": "Захиалга зассан",
  "booking.rescheduled": "Хуваарь өөрчилсөн",
  "booking.payment_updated": "Төлбөр шинэчилсэн",
  "booking.cancelled": "Захиалга цуцалсан",
  "booking.deleted": "Захиалга устгасан",
  "preorder.created": "Урьдчилсан захиалга үүсгэсэн",
  "preorder.updated": "Урьдчилсан захиалга зассан",
  "preorder.converted": "Үндсэн захиалга болгосон",
  "preorder.cancelled": "Урьдчилсан захиалга цуцалсан",
  "product.created": "Бүтээгдэхүүн үүсгэсэн",
  "product.updated": "Бүтээгдэхүүн зассан",
  "product.disabled": "Бүтээгдэхүүн идэвхгүй болгосон",
  "product.deleted": "Бүтээгдэхүүн устгасан",
  "user.created": "Хэрэглэгч үүсгэсэн",
  "user.updated": "Хэрэглэгч зассан",
  "user.role_changed": "Хэрэглэгчийн эрх өөрчилсөн",
  "user.activated": "Хэрэглэгч идэвхжүүлсэн",
  "user.deactivated": "Хэрэглэгч идэвхгүй болгосон",
};
const auditTypeLabels: Record<string, string> = { booking: "Захиалга", preorder: "Урьдчилсан захиалга", product: "Бүтээгдэхүүн", user: "Хэрэглэгч" };
function auditValue(value: unknown) {
  if (value === null || value === undefined || value === "") return "Хоосон";
  if (typeof value === "object") return JSON.stringify(value);
  return String(value);
}
const auditFieldLabels: Record<string, string> = {
  note_id: "Тэмдэглэлийн дугаар",
  created_at: "Бичсэн огноо",
  actor_display_name: "Ажилтан",
  change: "Өөрчлөлт",
  booking_no: "Захиалгын дугаар",
  customer: "Үйлчлүүлэгч",
  phone: "Утас",
  plate: "Улсын дугаар",
  vehicle: "Автомашин",
  product_name: "Бүтээгдэхүүн",
  branch: "Салбар",
  booking_date: "Өдөр",
  booking_time: "Цаг",
  bookingDate: "Өдөр",
  bookingTime: "Цаг",
  total_price: "Нийт үнэ",
  totalPrice: "Нийт үнэ",
  advance: "Урьдчилгаа",
  final_paid: "Эцсийн төлбөр",
  finalPaid: "Эцсийн төлбөр",
  status: "Төлөв",
  manufacture_year: "Үйлдвэрлэсэн он",
  manufactureYear: "Үйлдвэрлэсэн он",
  advanceType: "Урьдчилгааны төрөл",
  advanceNote: "Урьдчилгааны тэмдэглэл",
};
const auditMoneyFields = new Set(["total_price", "totalPrice", "advance", "final_paid", "finalPaid"]);
function isAuditChange(value: unknown): value is { from?: unknown; to?: unknown } {
  return typeof value === "object" && value !== null && ("from" in value || "to" in value);
}
function auditDate(value: unknown) {
  if (typeof value !== "string") return auditValue(value);
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  return match ? `${match[1]}.${match[2]}.${match[3]}` : value;
}
function auditDisplayValue(key: string, value: unknown) {
  if ((key === "manufacture_year" || key === "manufactureYear") && (value === null || value === undefined || value === "")) return "Тодорхойгүй";
  if (key === "booking_date" || key === "bookingDate") return auditDate(value);
  if (auditMoneyFields.has(key) && typeof value === "number") return `${money.format(value)}₮`;
  return auditValue(value);
}
function auditChange(details: Record<string, unknown>, key: string) {
  const value = details[key];
  return isAuditChange(value) ? value : undefined;
}
function auditSchedule(details: Record<string, unknown>) {
  const date = details.booking_date ?? details.bookingDate;
  const time = details.booking_time ?? details.bookingTime;
  return `${auditDate(date)}${time ? ` ${auditValue(time)}` : ""}`;
}
function auditSummary(log: AuditLog) {
  const details = log.details || {};
  if (!Object.keys(details).length) return "";
  if (log.action === "booking.deleted") {
    return `${auditValue(details.customer || details.booking_no)} · ${auditValue(details.plate)} · ${auditValue(details.vehicle)} · ${auditValue(details.branch)} · ${auditSchedule(details)}`;
  }
  if (log.action === "booking.rescheduled") {
    const branch = auditChange(details, "branch");
    const date = auditChange(details, "booking_date") || auditChange(details, "bookingDate");
    const fromBranch = branch ? auditValue(branch.from) : auditValue(details.branch);
    const toBranch = branch ? auditValue(branch.to) : fromBranch;
    const fromDate = date ? auditDate(date.from) : auditDate(details.booking_date ?? details.bookingDate);
    const toDate = date ? auditDate(date.to) : fromDate;
    return `${fromBranch} → ${toBranch} · ${fromDate} → ${toDate}`;
  }
  if (log.action === "booking.payment_updated") {
    const paymentKey = auditChange(details, "advance") ? "advance" : auditChange(details, "finalPaid") ? "finalPaid" : "final_paid";
    const payment = auditChange(details, paymentKey);
    const paymentLabel = paymentKey === "advance" ? "Урьдчилгаа" : "Эцсийн төлбөр";
    return payment ? `${paymentLabel}: ${auditDisplayValue(paymentKey, payment.from)} → ${auditDisplayValue(paymentKey, payment.to)}` : "";
  }
  return Object.entries(details)
    .filter(([, value]) => isAuditChange(value))
    .slice(0, 2)
    .map(([key, value]) => {
      const change = isAuditChange(value) ? value : undefined;
      return `${auditFieldLabels[key] || key}: ${auditDisplayValue(key, change?.to ?? change?.from)}`;
    })
    .join(" · ");
}
function auditDetailValue(details: Record<string, unknown>, key: string) {
  const value = details[key];
  if (isAuditChange(value)) return value.to ?? value.from;
  return value;
}
function auditObject(log: AuditLog) {
  const details = log.details || {};
  if (log.entityType === "booking") {
    const plate = auditDetailValue(details, "plate") || log.displayPlate;
    const bookingNo = auditDetailValue(details, "booking_no") ?? auditDetailValue(details, "bookingNo") ?? log.entityRef;
    return { primary: auditValue(plate || bookingNo || (log.entityId ? `#${log.entityId}` : "-")), secondary: plate ? auditValue(bookingNo) : undefined };
  }
  if (log.entityType === "preorder") return { primary: auditValue(auditDetailValue(details, "plate") || log.entityRef || "-") };
  if (log.entityType === "product") return { primary: auditValue(auditDetailValue(details, "name") || auditDetailValue(details, "product_name") || log.entityRef || "-") };
  if (log.entityType === "user") return { primary: auditValue(auditDetailValue(details, "email") || log.entityRef || "-") };
  return { primary: log.entityRef || (log.entityId ? `#${log.entityId}` : "-") };
}
function AuditLogView() {
  const [logs, setLogs] = useState<AuditLog[]>([]);
  const [logsStatus, setLogsStatus] = useState<OptionalLoadStatus>("loading");
  const [retryAttempt, setRetryAttempt] = useState(0);
  const [filters, setFilters] = useState({ dateFrom: "", dateTo: "", actor: "", action: "", entityType: "", search: "" });
  const [expanded, setExpanded] = useState<number | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    setLogsStatus("loading");
    const query = new URLSearchParams(Object.entries(filters).filter(([, value]) => value) as string[][]);
    fetchWithTimeout(`/api/audit-logs?${query}`, controller.signal)
      .then((data: { logs?: AuditLog[] }) => {
        if (controller.signal.aborted) return;
        setLogs(data.logs || []);
        setLogsStatus("loaded");
      })
      .catch(() => { if (!controller.signal.aborted) setLogsStatus("error"); });
    return () => controller.abort();
  }, [filters, retryAttempt]);
  const updateFilter = (key: keyof typeof filters, value: string) => setFilters((current) => ({ ...current, [key]: value }));
  return (
    <section className="panel">
      <div className="panel-head audit-filters">
        <input type="date" aria-label="Огноо эхлэх" value={filters.dateFrom} onChange={(e) => updateFilter("dateFrom", e.target.value)} />
        <input type="date" aria-label="Огноо дуусах" value={filters.dateTo} onChange={(e) => updateFilter("dateTo", e.target.value)} />
        <input placeholder="Хэрэглэгч" value={filters.actor} onChange={(e) => updateFilter("actor", e.target.value)} />
        <select value={filters.action} onChange={(e) => updateFilter("action", e.target.value)}>
          <option value="">Бүх үйлдэл</option>
          {Object.entries(auditActionLabels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
        </select>
        <select value={filters.entityType} onChange={(e) => updateFilter("entityType", e.target.value)}>
          <option value="">Бүх төрөл</option><option value="booking">Захиалга</option><option value="preorder">Урьдчилсан захиалга</option><option value="product">Бүтээгдэхүүн</option><option value="user">Хэрэглэгч</option>
        </select>
        <input placeholder="Дугаар, хэрэглэгч хайх" value={filters.search} onChange={(e) => updateFilter("search", e.target.value)} />
      </div>
      <div className="table-wrap">
        <table>
          <thead><tr><th>ОГНОО</th><th>ХЭРЭГЛЭГЧ</th><th>ҮЙЛДЭЛ</th><th>ТӨРӨЛ</th><th>ОБЪЕКТ</th><th>ӨӨРЧЛӨЛТ</th></tr></thead>
          <tbody>{logs.map((log) => {
            const changeEntries = Object.entries(log.details || {});
            const meaningfulEntries = changeEntries.filter(([, value]) => value !== undefined && value !== null && value !== "");
            const summary = auditSummary(log);
            const object = auditObject(log);
            return <tr key={log.id}>
              <td data-label="Огноо">{new Intl.DateTimeFormat("mn-MN", { dateStyle: "short", timeStyle: "short" }).format(new Date(log.createdAt))}</td>
              <td data-label="Хэрэглэгч"><b>{log.actorEmail}</b><small>{log.actorRole || ""}</small></td>
              <td data-label="Үйлдэл"><span className="status-badge">{auditActionLabels[log.action] || log.action}</span></td>
              <td data-label="Төрөл">{auditTypeLabels[log.entityType] || log.entityType}</td>
              <td data-label="Объект"><b className="audit-object-primary">{object.primary}</b>{object.secondary && <small className="audit-object-secondary">{object.secondary}</small>}</td>
              <td data-label="Өөрчлөлт">{meaningfulEntries.length ? <><span className="audit-summary">{summary || "Нэмэлт мэдээлэлтэй"}</span><button className="soft" onClick={() => setExpanded(expanded === log.id ? null : log.id)}>{expanded === log.id ? "Хураах" : "Дэлгэрүүлж харах"}</button>{expanded === log.id && <div className="audit-details">{changeEntries.map(([key, value]) => { const change = isAuditChange(value) ? value : undefined; return <div key={key}><b>{auditFieldLabels[key] || key}</b><span>{change?.from !== undefined ? `${auditDisplayValue(key, change.from)} → ` : ""}{change?.to !== undefined ? auditDisplayValue(key, change.to) : auditDisplayValue(key, value)}</span></div>; })}</div>}</> : <span className="audit-empty">Нэмэлт мэдээлэлгүй</span>}</td>
            </tr>;
          })}</tbody>
        </table>
        {logsStatus === "loading" && (logs.length === 0 ? <SectionLoading message="Бүртгэл ачаалж байна..." /> : <small className="form-hint" role="status">Шинэчилж байна...</small>)}
        {logsStatus === "error" && <ResourceNotice message="Бүртгэлийг ачаалж чадсангүй." onRetry={() => setRetryAttempt((attempt) => attempt + 1)} />}
        {logsStatus === "loaded" && !logs.length && <div className="empty">Бүртгэл олдсонгүй.</div>}
      </div>
    </section>
  );
}
function BookingTable({
  onDelete,
  onReturn,
  returnEnabled = false,
  onNotes,
  onProcess,
  rows,
  sort = null,
  onSort,
  onEdit,
  onComplete,
  loading,
  role = "admin",
}: {
  onDelete: (id: number) => void;
  onReturn?: (b: Booking) => void;
  returnEnabled?: boolean;
  onNotes: (b: Booking) => void;
  onProcess: (b: Booking) => void;
  rows: Booking[];
  sort?: BookingSort;
  onSort: (key: BookingSortKey) => void;
  onEdit: (b: Booking) => void;
  onComplete: (b: Booking) => void;
  loading: boolean;
  role?: Role;
}) {
  const mechanic =
      role === "mechanic" ||
      (rows.length > 0 && rows[0].totalPrice === undefined),
    editable = !mechanic;
  return (
    <div className="table-wrap booking-table-wrap">
      <table className={editable ? "has-actions" : undefined}>
        <thead>
          <tr>
            <SortHeader label="БҮРТГЭСЭН" sortKey="registered" sort={sort} onSort={onSort} />
            <SortHeader label="ХАРИЛЦАГЧ" sortKey="customer" sort={sort} onSort={onSort} />
            <SortHeader label="АВТОМАШИН" sortKey="vehicle" sort={sort} onSort={onSort} />
            <SortHeader label="ХУВААРЬ" sortKey="schedule" sort={sort} onSort={onSort} />
            <SortHeader label="ҮЙЛЧИЛГЭЭНИЙ ЯВЦ" sortKey="progress" sort={sort} onSort={onSort} />
            <SortHeader label="ТӨЛБӨР" sortKey="payment" sort={sort} onSort={onSort} />
            <th>ТЭМДЭГЛЭЛ</th>
            {editable && <th>ҮЙЛДЭЛ</th>}
          </tr>
        </thead>
        <tbody>
          {rows.map((b) => (
            <tr key={b.id}>
              <td data-label="Бүртгэсэн" className="registered-cell">
                <RegisteredAt value={b.createdAt} />
              </td>
              <td data-label="Харилцагч">
                <b className="customer-name">{b.customer}</b>
                <a className="customer-phone" href={`tel:${b.phone.replace(/\s+/g, "")}`}>📞 {b.phone}</a>
                <span className="booking-number">#{b.bookingNo}</span>
              </td>
              <td data-label="Автомашин">
                <b className="vehicle-model">{b.vehicle}</b>
                <span className="vehicle-plate">{b.plate}</span>
                <small>{b.manufactureYear || "Тодорхойгүй"}</small>
              </td>
              <td data-label="Хуваарь">
                {isActiveBooking(b) && !b.handoverCompleted && b.date >= iso() && <small>Дараагийн товлол</small>}
                <b>{b.branch}</b>
                <small>
                  {b.date} · {b.time}
                </small>
                {b.programmingCompleted && !b.installationCompleted && <small>Төхөөрөмж суурилуулах</small>}
                {b.installationCompleted && !b.programmingCompleted && <small>Программ уншуулах</small>}
                <span className={`mobile-booking-status status-badge ${b.status === "Баталгаажсан" || b.status === "Дууссан" ? "status-converted" : !isActiveBooking(b) ? "status-cancelled" : "status-new"}`}>{b.status}</span>
              </td>
              <td data-label="Үйлчилгээний явц">
                <BookingProgress booking={b} />
                <button type="button" className="soft booking-progress-detail" onClick={() => onProcess(b)}>Үйлчилгээний явц</button>
              </td>
              <td data-label="Төлбөр">
                {mechanic ? (
                  <>
                    <b className={b.advancePaid ? "paid" : "unpaid"}>
                      Урьдчилгаа {b.advancePaid ? "төлсөн" : "төлөөгүй"}
                    </b>
                    <small>
                      Үлдэгдэл {b.balancePaid ? "төлсөн" : "төлөөгүй"}
                    </small>
                  </>
                ) : (
                  <>
                    <b>{money.format(b.totalPrice || 0)}₮</b>
                    <span className={`booking-payment-badge ${balance(b) === 0 ? "payment-paid" : (b.advance || 0) + (b.finalPaid || 0) > 0 ? "payment-partial" : "payment-unpaid"}`}>
                      {balance(b) === 0 ? "Төлөгдсөн" : (b.advance || 0) + (b.finalPaid || 0) > 0 ? `Үлдэгдэл ${money.format(balance(b))}₮` : "Төлөгдөөгүй"}
                    </span>
                  </>
                )}
              </td>
              <td data-label="Тэмдэглэл"><NotePreview summary={b} editable={editable} onOpen={() => onNotes(b)} /></td>
              {editable && (
                <td data-label="Үйлдэл">
                  <div className="row-actions">
                    <button onClick={() => onEdit(b)}>Хуваарь</button>
                    {balance(b) > 0 && (
                      <button className="pay" onClick={() => onComplete(b)}>
                        {(b.advance || 0) + (b.finalPaid || 0) > 0 ? "Үлдэгдэл авах" : "Төлбөр авах"}
                      </button>
                    )}
                    <BookingActionMenu
                      canReturn={Boolean(returnEnabled && onReturn && !returnIneligibleReason({ status: b.status, advance: b.advance ?? 0, finalPaid: b.finalPaid ?? 0,
                        programmingCompleted: b.programmingCompleted === true, installationCompleted: b.installationCompleted === true,
                        handoverCompleted: b.handoverCompleted === true }, b.hasArrived === true, false))}
                      canDelete={!hasBookingDeleteEvidence(b)}
                      onReturn={() => onReturn?.(b)} onDelete={() => onDelete(b.id)} />
                  </div>
                </td>
              )}
            </tr>
          ))}
        </tbody>
      </table>
      {loading && (rows.length === 0 ? <SectionLoading message="Бүртгэл ачаалж байна…" /> : <small className="form-hint" role="status">Шинэчилж байна...</small>)}
      {!loading && rows.length === 0 && (
        <div className="empty">Одоогоор захиалга алга.</div>
      )}
    </div>
  );
}
function RegisteredAt({ value }: { value?: string | null }) {
  if (!value || Number.isNaN(Date.parse(value))) return <span className="registered-time">—</span>;
  const [date, time] = formatProcessTimestamp(value).split(" · ");
  return <time dateTime={value} className="registered-at"><b className="registered-date">{date}</b><span className="registered-time">{time}</span></time>;
}
function SortHeader({ label, sortKey, sort, onSort }: { label: string; sortKey: BookingSortKey; sort: BookingSort; onSort: (key: BookingSortKey) => void }) {
  const active = sort?.key === sortKey;
  return (
    <th aria-sort={active ? (sort.direction === "asc" ? "ascending" : "descending") : "none"}>
      <button type="button" className={`sort-header${active ? " is-active" : ""}`} onClick={() => onSort(sortKey)}>
        {label}
        <span className="sort-indicator" data-sort={active ? sort.direction : "none"} aria-hidden="true" />
      </button>
    </th>
  );
}
function EditModal({
  onProcess,
  booking,
  onClose,
  onSave,
  saving,
}: {
  booking: Booking;
  onProcess: () => void;
  onClose: () => void;
  onSave: (id: number, p: Record<string, unknown>) => void;
  saving: boolean;
}) {
  const [branch, setBranch] = useState(booking.branch),
    [date, setDate] = useState(booking.date),
    [time, setTime] = useState(booking.time),
    [manufactureYear, setManufactureYear] = useState(booking.manufactureYear ? String(booking.manufactureYear) : "");
  return (
    <div className="modal-backdrop" onMouseDown={onClose}>
      <div className="modal" onMouseDown={(e) => e.stopPropagation()}>
        <p className="eyebrow">{booking.bookingNo}</p>
        <h2>Хуваарь өөрчлөх</h2>
        <ProcessBadge booking={booking} />
        <button type="button" className="soft" onClick={onProcess}>Үйлчилгээний явц / Ирэлтийн түүх</button>
        <p>
          {booking.plate} · {booking.customer}
        </p>
        <div className="fields one">
          <Field label="Салбар">
            <select value={branch} onChange={(e) => setBranch(e.target.value)}>
              {branches.map((b) => (
                <option key={b}>{b}</option>
              ))}
            </select>
          </Field>
          <Field label="Шинэ өдөр">
            <input
              type="date"
              value={date}
              onChange={(e) => setDate(e.target.value)}
            />
          </Field>
          <Field label="Шинэ цаг">
            <input
              type="time"
              value={time}
              onChange={(e) => setTime(e.target.value)}
            />
          </Field>
          <Field label="Үйлдвэрлэсэн он">
            <input type="number" inputMode="numeric" min="1950" max={new Date().getFullYear() + 1} value={manufactureYear} onChange={(e) => setManufactureYear(e.target.value)} />
          </Field>
        </div>
        <div className="shift-buttons">
          <button onClick={() => setDate(addDays(date, -1))}>
            ← 1 өдөр урагш
          </button>
          <button onClick={() => setDate(addDays(date, 1))}>
            1 өдөр хойш →
          </button>
        </div>
        <div className="form-actions">
          <button className="cancel" onClick={onClose}>
            Цуцлах
          </button>
          <button
            className="primary"
            disabled={saving}
            onClick={() => onSave(booking.id, { branch, date, time, manufactureYear })}
          >
            {saving ? "Хадгалж байна..." : "Хадгалах"}
          </button>
        </div>
      </div>
    </div>
  );
}
