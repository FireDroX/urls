import type * as React from 'react'
import { FieldGroup } from '#components/ui/field'
import { cn } from '#lib/utils'

export function DialogFormBody({ className, ...props }: React.ComponentProps<'div'>) {
  return (
    <div
      data-slot="dialog-body"
      className={cn('-mx-4 -my-1 min-h-0 flex-1 overflow-y-auto px-4 py-1', className)}
    >
      <FieldGroup {...props} />
    </div>
  )
}
