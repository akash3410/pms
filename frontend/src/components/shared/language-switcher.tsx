import { Check } from "lucide-react"
import { useTranslation } from "react-i18next"

import {
  changeLanguage,
  isSupportedLanguage,
  SUPPORTED_LANGUAGES,
  type LanguageCode,
} from "@/i18n"
import { cn } from "@/lib/utils"

/**
 * English / বাংলা selector.
 *
 * Switching is immediate (no reload, no confirmation dialog, no navigation
 * reset) and the choice is persisted in localStorage. The control is a single
 * radiogroup so keyboard and screen-reader users get the selected state.
 */
export function LanguageSwitcher() {
  const { t, i18n } = useTranslation()
  const current: LanguageCode = isSupportedLanguage(i18n.language) ? i18n.language : "en"

  return (
    <div
      role="radiogroup"
      aria-label={t("common:language.title")}
      className="grid gap-2 sm:grid-cols-2"
    >
      {SUPPORTED_LANGUAGES.map((language) => {
        const selected = current === language.code
        const label =
          language.code === "en"
            ? t("common:language.english")
            : t("common:language.bengali")
        return (
          <button
            key={language.code}
            type="button"
            role="radio"
            aria-checked={selected}
            aria-label={
              language.code === "en"
                ? t("common:language.changeToEnglish")
                : t("common:language.changeToBengali")
            }
            onClick={() => void changeLanguage(language.code)}
            className={cn(
              "flex items-center justify-between gap-3 rounded-lg border px-4 py-3 text-left transition-colors",
              "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring",
              selected
                ? "border-primary bg-primary/5"
                : "border-border hover:bg-accent",
            )}
          >
            <span className="min-w-0">
              <span className="block text-sm font-semibold" lang={language.code}>
                {label}
              </span>
              <span className="block text-xs text-muted-foreground">
                {language.englishLabel}
              </span>
            </span>
            {selected ? (
              <Check className="size-4 shrink-0 text-primary" aria-hidden="true" />
            ) : null}
          </button>
        )
      })}
    </div>
  )
}
