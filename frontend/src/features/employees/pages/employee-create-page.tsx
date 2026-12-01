import { zodResolver } from "@hookform/resolvers/zod"
import { AlertCircle, Loader2 } from "lucide-react"
import * as React from "react"
import { useForm } from "react-hook-form"
import { Link, useNavigate } from "react-router-dom"
import { toast } from "sonner"
import { z } from "zod"

import { PageHeader } from "@/components/layout/page-header"
import { FormField, FormGrid } from "@/components/shared/form-field"
import { Alert, AlertDescription, Checkbox } from "@/components/ui/misc"
import { Button } from "@/components/ui/button"
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card"
import { Input } from "@/components/ui/input"
import { employeesApi } from "@/features/employees/api"
import { useRoles } from "@/features/rbac/hooks"
import { normalizeError } from "@/lib/api/errors"

const schema = z.object({
  username: z
    .string()
    .trim()
    .min(1, "Username is required.")
    .max(150, "At most 150 characters.")
    .regex(
      /^[\w.@+-]+$/,
      "Use letters, digits and @ . + - _ only (Django username rules).",
    ),
  password: z.string().min(8, "Use at least 8 characters."),
  full_name: z.string().trim().min(1, "Full name is required.").max(150),
  employee_code: z.string().trim().min(1, "Employee code is required.").max(40),
  role_ids: z.array(z.string()),
  email: z.union([z.literal(""), z.email("Enter a valid email address.")]),
})

type FormValues = z.infer<typeof schema>

export function EmployeeCreatePage() {
  const navigate = useNavigate()
  const [formError, setFormError] = React.useState<string | null>(null)
  const roles = useRoles({ page_size: 200, is_active: true, ordering: "name" })

  const form = useForm<FormValues>({
    resolver: zodResolver(schema),
    defaultValues: {
      username: "",
      password: "",
      full_name: "",
      employee_code: "",
      role_ids: [],
      email: "",
    },
  })

  const selectedRoleIds = form.watch("role_ids")

  const onSubmit = form.handleSubmit(async (values) => {
    setFormError(null)
    try {
      const employee = await employeesApi.create({
        username: values.username,
        password: values.password,
        full_name: values.full_name,
        employee_code: values.employee_code,
        roles: values.role_ids,
        email: values.email,
      })
      toast.success(`${employee.full_name} created.`)
      navigate(`/employees/${employee.id}`, { replace: true })
    } catch (error) {
      const apiError = normalizeError(error)
      setFormError(apiError.detail)
      for (const [field, messages] of Object.entries(apiError.fieldErrors)) {
        const target = field === "roles" || field === "role" ? "role_ids" : field
        if (target in values) {
          form.setError(target as keyof FormValues, {
            message: messages.join(" "),
          })
        }
      }
    }
  })

  return (
    <div className="space-y-5">
      <PageHeader
        title="New employee"
        description="Creates an account immediately with a password you set. Business roles come from Dynamic RBAC and can be combined."
        crumbs={[{ label: "Employees", to: "/employees" }, { label: "New" }]}
        actions={
          <Button variant="outline" asChild>
            <Link to="/employees">Cancel</Link>
          </Button>
        }
      />

      <form onSubmit={onSubmit} className="grid gap-5 lg:grid-cols-[1.4fr_1fr]" noValidate>
        <Card>
          <CardHeader>
            <CardTitle>Account details</CardTitle>
            <CardDescription>
              The username and employee code must be unique.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            {formError ? (
              <Alert variant="destructive">
                <AlertCircle />
                <AlertDescription>{formError}</AlertDescription>
              </Alert>
            ) : null}

            <FormGrid>
              <FormField
                id="full_name"
                label="Full name"
                required
                error={form.formState.errors.full_name?.message}
              >
                <Input id="full_name" autoFocus {...form.register("full_name")} />
              </FormField>

              <FormField
                id="employee_code"
                label="Employee code"
                required
                error={form.formState.errors.employee_code?.message}
                description="Stored upper-case."
              >
                <Input id="employee_code" placeholder="EMP-001" {...form.register("employee_code")} />
              </FormField>

              <FormField
                id="username"
                label="Username"
                required
                error={form.formState.errors.username?.message}
              >
                <Input id="username" autoComplete="off" {...form.register("username")} />
              </FormField>

              <FormField
                id="password"
                label="Initial password"
                required
                error={form.formState.errors.password?.message}
                description="Share it securely; the employee can change it after signing in."
              >
                <Input
                  id="password"
                  type="password"
                  autoComplete="new-password"
                  {...form.register("password")}
                />
              </FormField>

              <FormField
                id="email"
                label="Email address"
                error={form.formState.errors.email?.message}
                description="Optional, but required for email invitations and password resets."
              >
                <Input id="email" type="email" {...form.register("email")} />
              </FormField>
            </FormGrid>

            <fieldset className="space-y-2">
              <legend className="text-sm font-medium">Roles</legend>
              <p className="text-xs text-muted-foreground">
                Assign one or more Dynamic Roles. System and custom roles are all
                listed; none is required, but an account with no role has no access.
              </p>
              {form.formState.errors.role_ids?.message ? (
                <p role="alert" className="text-xs font-medium text-destructive">
                  {form.formState.errors.role_ids.message}
                </p>
              ) : null}
              {roles.isPending ? (
                <p className="text-xs text-muted-foreground">Loading roles…</p>
              ) : roles.isError ? (
                <p role="alert" className="text-xs text-destructive">
                  Could not load roles. {normalizeError(roles.error).detail}
                </p>
              ) : (roles.data?.results ?? []).length === 0 ? (
                <p className="text-xs text-muted-foreground">
                  No active roles are available. Create one under Roles first.
                </p>
              ) : (
                <div className="max-h-48 space-y-1.5 overflow-y-auto rounded-lg border border-border p-2">
                  {(roles.data?.results ?? []).map((role) => {
                    const checked = selectedRoleIds.includes(role.id)
                    return (
                      <label
                        key={role.id}
                        className="flex items-start gap-2 rounded px-1 py-1 text-sm hover:bg-muted"
                      >
                        <Checkbox
                          checked={checked}
                          onCheckedChange={(next) =>
                            form.setValue(
                              "role_ids",
                              next === true
                                ? [...selectedRoleIds, role.id]
                                : selectedRoleIds.filter((id) => id !== role.id),
                              { shouldDirty: true },
                            )
                          }
                        />
                        <span className="space-y-0.5">
                          <span className="flex items-center gap-2">
                            {role.name}
                            <code className="text-xs text-muted-foreground">
                              {role.code}
                            </code>
                          </span>
                          {role.description ? (
                            <span className="block text-xs text-muted-foreground">
                              {role.description}
                            </span>
                          ) : null}
                        </span>
                      </label>
                    )
                  })}
                </div>
              )}
            </fieldset>
          </CardContent>
        </Card>

        <Card className="h-fit">
          <CardHeader>
            <CardTitle>What the backend does</CardTitle>
          </CardHeader>
          <CardContent className="space-y-3 text-sm text-muted-foreground">
            <ul className="list-disc space-y-2 pl-4">
              <li>
                Each selected Role is assigned through Dynamic RBAC
                (<code>UserRole</code>), with assignment history preserved.
              </li>
              <li>
                System roles also create their department membership so the
                employee can be assigned production work.
              </li>
              <li>
                An email verification message is queued when an address is provided.
              </li>
              <li>
                The account is audited as <code>user.created</code>.
              </li>
            </ul>
            <Button type="submit" className="w-full" disabled={form.formState.isSubmitting}>
              {form.formState.isSubmitting ? (
                <>
                  <Loader2 className="size-4 animate-spin" />
                  Creating…
                </>
              ) : (
                "Create employee"
              )}
            </Button>
          </CardContent>
        </Card>
      </form>
    </div>
  )
}
