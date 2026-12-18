/**
 * Web i18n runtime.
 *
 * English is the default and the fallback. The saved preference lives in
 * localStorage (`poms.language`), so it survives refreshes, new tabs and
 * logout/login. Resources are bundled statically, so initialization is
 * synchronous and the first paint never flashes the wrong language.
 */
import i18n from "i18next";
import { initReactI18next } from "react-i18next";

import enAudit from "@/locales/en/audit.json";
import enAuthentication from "@/locales/en/authentication.json";
import enCommon from "@/locales/en/common.json";
import enDashboard from "@/locales/en/dashboard.json";
import enEmployees from "@/locales/en/employees.json";
import enInvitations from "@/locales/en/invitations.json";
import enNavigation from "@/locales/en/navigation.json";
import enOrders from "@/locales/en/orders.json";
import enProduction from "@/locales/en/production.json";
import enReports from "@/locales/en/reports.json";
import enSettings from "@/locales/en/settings.json";
import enStatuses from "@/locales/en/statuses.json";
import enTargets from "@/locales/en/targets.json";
import enUsers from "@/locales/en/users.json";
import enValidation from "@/locales/en/validation.json";
import bnAudit from "@/locales/bn/audit.json";
import bnAuthentication from "@/locales/bn/authentication.json";
import bnCommon from "@/locales/bn/common.json";
import bnDashboard from "@/locales/bn/dashboard.json";
import bnEmployees from "@/locales/bn/employees.json";
import bnInvitations from "@/locales/bn/invitations.json";
import bnNavigation from "@/locales/bn/navigation.json";
import bnOrders from "@/locales/bn/orders.json";
import bnProduction from "@/locales/bn/production.json";
import bnReports from "@/locales/bn/reports.json";
import bnSettings from "@/locales/bn/settings.json";
import bnStatuses from "@/locales/bn/statuses.json";
import bnTargets from "@/locales/bn/targets.json";
import bnUsers from "@/locales/bn/users.json";
import bnValidation from "@/locales/bn/validation.json";

export type LanguageCode = "en" | "bn";

export const DEFAULT_LANGUAGE: LanguageCode = "en";
export const SUPPORTED_LANGUAGES: readonly { code: LanguageCode; nativeLabel: string; englishLabel: string }[] = [
  { code: "en", nativeLabel: "English", englishLabel: "English" },
  { code: "bn", nativeLabel: "বাংলা", englishLabel: "Bengali" },
];

export const NAMESPACES = [
  "common",
  "navigation",
  "authentication",
  "validation",
  "statuses",
  "dashboard",
  "orders",
  "production",
  "targets",
  "employees",
  "users",
  "reports",
  "settings",
  "audit",
  "invitations",
] as const;

const STORAGE_KEY = "poms.language";

const resources = {
  en: {
    common: enCommon,
    navigation: enNavigation,
    authentication: enAuthentication,
    validation: enValidation,
    statuses: enStatuses,
    dashboard: enDashboard,
    orders: enOrders,
    production: enProduction,
    targets: enTargets,
    employees: enEmployees,
    users: enUsers,
    reports: enReports,
    settings: enSettings,
    audit: enAudit,
    invitations: enInvitations,
  },
  bn: {
    common: bnCommon,
    navigation: bnNavigation,
    authentication: bnAuthentication,
    validation: bnValidation,
    statuses: bnStatuses,
    dashboard: bnDashboard,
    orders: bnOrders,
    production: bnProduction,
    targets: bnTargets,
    employees: bnEmployees,
    users: bnUsers,
    reports: bnReports,
    settings: bnSettings,
    audit: bnAudit,
    invitations: bnInvitations,
  },
};

export function isSupportedLanguage(value: unknown): value is LanguageCode {
  return value === "en" || value === "bn";
}

/** Read the persisted preference; any failure falls back to English. */
export function readStoredLanguage(): LanguageCode {
  try {
    const stored = window.localStorage.getItem(STORAGE_KEY);
    return isSupportedLanguage(stored) ? stored : DEFAULT_LANGUAGE;
  } catch {
    return DEFAULT_LANGUAGE;
  }
}

function persistLanguage(code: LanguageCode): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, code);
  } catch {
    // Storage can be unavailable (private mode); the language still applies.
  }
  try {
    document.documentElement.lang = code;
  } catch {
    // Non-browser environments (tests) have no document.
  }
}

const initialLanguage = typeof window === "undefined" ? DEFAULT_LANGUAGE : readStoredLanguage();

void i18n.use(initReactI18next).init({
  resources,
  lng: initialLanguage,
  fallbackLng: DEFAULT_LANGUAGE,
  supportedLngs: ["en", "bn"],
  defaultNS: "common",
  ns: [...NAMESPACES],
  fallbackNS: "common",
  interpolation: { escapeValue: false },
  returnNull: false,
  initAsync: false,
});

i18n.on("languageChanged", (lng) => {
  if (isSupportedLanguage(lng)) persistLanguage(lng);
});

if (typeof document !== "undefined") {
  document.documentElement.lang = initialLanguage;
}

export function getLanguage(): LanguageCode {
  return isSupportedLanguage(i18n.language) ? i18n.language : DEFAULT_LANGUAGE;
}

/** Change the active language immediately and persist the choice. */
export async function changeLanguage(code: LanguageCode): Promise<void> {
  if (!isSupportedLanguage(code) || code === getLanguage()) return;
  await i18n.changeLanguage(code);
}

/** Locale used for Intl date/number formatting. English = en-GB. */
export function localeFor(language: LanguageCode = getLanguage()): string {
  return language === "bn" ? "bn-BD" : "en-GB";
}

export default i18n;
