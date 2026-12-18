import * as React from "react"
import { useTranslation } from "react-i18next"
import { Navigate, useLocation } from "react-router-dom"

import { PermissionDeniedState } from "@/components/feedback/states"
import { LoadingState } from "@/components/feedback/states"
import { useSession } from "@/features/auth/session"
import { useAccess } from "@/app/access"

/** Full-page loader while the stored session is validated. */
export function SessionLoadingScreen() {
  const { t } = useTranslation()
  return (
    <div className="flex min-h-screen items-center justify-center bg-background">
      <LoadingState label={t("common:states.restoringSession")} />
    </div>
  )
}

/** Sends anonymous visitors to /login, preserving the attempted location. */
export function RequireAuth({ children }: { children: React.ReactNode }) {
  const { status } = useSession()
  const location = useLocation()

  if (status === "loading") return <SessionLoadingScreen />
  if (status === "anonymous") {
    return (
      <Navigate
        to="/login"
        replace
        state={{ from: `${location.pathname}${location.search}` }}
      />
    )
  }
  return <>{children}</>
}

/** Blocks a route when the user's effective permissions do not include it. */
export function RequirePermission({
  permission,
  children,
}: {
  permission: string[]
  children: React.ReactNode
}) {
  const { t } = useTranslation()
  const { canAny, accessDenied } = useAccess()

  if (accessDenied) {
    return <PermissionDeniedState description={t("common:errors.accessDeniedResolve")} />
  }
  if (!canAny(...permission)) {
    return <PermissionDeniedState description={t("common:errors.accessDeniedPermission")} />
  }
  return <>{children}</>
}
