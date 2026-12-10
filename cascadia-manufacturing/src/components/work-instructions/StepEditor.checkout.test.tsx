// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Cascadia PLM LLC

import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { StepEditor } from './StepEditor'
import type { WorkInstructionStep } from '@/items/types/work-instruction'

const steps: Array<WorkInstructionStep> = [
  {
    id: 'step',
    workInstructionId: 'wi',
    orderIndex: 0,
    content: { blocks: [] },
  },
]
const props = {
  steps,
  workInstructionId: 'wi',
  onAddStep: vi.fn(),
  onDeleteStep: vi.fn(),
  onReorderSteps: vi.fn(),
}

afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

it.each(['timer', 'unmount'] as const)(
  'sends the original checkout generation when flushing a queued edit by %s',
  (flush) => {
    vi.useFakeTimers()
    const send = vi.fn()
    const bindGeneration =
      (generation: string) =>
      (stepId: string, data: Partial<WorkInstructionStep>) =>
        Promise.resolve(send({ stepId, data, generation }))
    const { rerender, unmount } = render(
      <StepEditor {...props} onUpdateStep={bindGeneration('10')} />,
    )

    fireEvent.change(screen.getByPlaceholderText('Step 1'), {
      target: { value: 'Prepare fixture' },
    })
    act(() => vi.advanceTimersByTime(300))
    rerender(<StepEditor {...props} onUpdateStep={bindGeneration('11')} />)
    expect(send).not.toHaveBeenCalled()

    if (flush === 'unmount') unmount()
    else act(() => vi.advanceTimersByTime(500))

    expect(send).toHaveBeenCalledExactlyOnceWith({
      stepId: 'step',
      data: { title: 'Prepare fixture' },
      generation: '10',
    })
  },
)
