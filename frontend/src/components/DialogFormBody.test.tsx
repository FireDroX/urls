/// <reference types="node" />
import { readFileSync } from 'node:fs'
import { render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { DialogFormBody } from './DialogFormBody'
import { Button } from './ui/button'
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from './ui/dialog'

const styles = readFileSync('src/index.css', 'utf8')

describe('DialogFormBody', () => {
  it('limits the dialog height in the stylesheet', () => {
    const rule = styles.match(/\[data-slot=dialog-content\]\s*\{([^}]*)\}/)?.[1] ?? ''
    expect(rule).toMatch(/max-height:\s*calc\(100dvh/)
    expect(rule).toMatch(/flex-direction:\s*column/)
  })

  it('scrolls the fields apart from the action buttons', () => {
    render(
      <Dialog open>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Title</DialogTitle>
          </DialogHeader>
          <form>
            <DialogFormBody>
              <input aria-label="field" />
            </DialogFormBody>
            <DialogFooter>
              <Button type="submit">Save</Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>,
    )

    const content = screen.getByRole('dialog')
    expect(content).toHaveAttribute('data-slot', 'dialog-content')
    const body = content.querySelector('[data-slot="dialog-body"]')
    expect(body).toHaveClass('overflow-y-auto')
    expect(body).toContainElement(screen.getByLabelText('field'))
    expect(body).not.toContainElement(screen.getByRole('button', { name: 'Save' }))
  })
})
