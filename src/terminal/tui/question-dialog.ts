// SPDX-License-Identifier: Apache-2.0
import {
  BoxRenderable,
  ScrollBoxRenderable,
  TextareaRenderable,
  TextRenderable,
  StyledText,
  TextAttributes,
  decodePasteBytes,
  parseColor,
} from '@opentui/core'
import type { CliRenderer, KeyEvent, MouseEvent, PasteEvent } from '@opentui/core'
import type {
  QuestionAnswer,
  QuestionRequest,
  QuestionResponse,
} from '@ayayaq/vivi/extensions/questions'
import { ModalScrollBoxRenderable, MouseActivation } from './tui-mouse.js'
import type { MouseHover } from './tui-mouse.js'

const MAX_ANSWER = 4000
type Focus = 'choices' | 'text' | 'actions'
interface Draft {
  answer?: QuestionAnswer
  text: string
}
interface DialogOptions {
  safe(text: string, limit?: number): string
  /** Human answers are screened by the host; this only removes display controls. */
  clean(text: string): string
  ready(): boolean
  mouseReady(): boolean
  hover: MouseHover
  availableHeight(): number
  status(text: string): void
  finish(response: QuestionResponse, mouse?: boolean): void
  foreground: string | import('@opentui/core').RGBA
  accent: string
  background: string
  selectedBackground: string
  selectedForeground: string
}

/** A per-request native editor. Choices are drafts until the human presses Submit. */
export class QuestionDialog {
  readonly box: BoxRenderable
  private readonly body!: ScrollBoxRenderable
  private readonly heading!: TextRenderable
  private readonly choices!: BoxRenderable
  private readonly editorBox!: BoxRenderable
  private readonly editor!: TextareaRenderable
  private readonly actions!: BoxRenderable
  private readonly progress!: TextRenderable
  private readonly mouse = new MouseActivation()
  private readonly drafts: Draft[]
  private page = 0
  private selected = 0
  private action = 0
  private focus: Focus = 'choices'
  private changing = false
  private disposed = false
  private context: object = {}
  private frame = 0
  private showDescriptions = false

  constructor(
    private readonly renderer: CliRenderer,
    readonly request: QuestionRequest,
    private readonly options: DialogOptions,
  ) {
    this.drafts = request.questions.map(() => ({ text: '' }))
    this.box = new BoxRenderable(renderer, {
      id: 'vivi-questions',
      width: '100%',
      height: 12,
      flexShrink: 0,
      flexDirection: 'column',
      border: true,
      borderColor: options.accent,
      titleColor: options.accent,
      title: request.questions.length === 1 ? 'Question' : 'Questions',
      paddingX: 1,
    })
    try {
      this.progress = new TextRenderable(renderer, {
        id: 'vivi-question-progress',
        height: 1,
        flexShrink: 0,
        fg: options.foreground,
        attributes: TextAttributes.DIM,
        wrapMode: 'none',
      })
      this.body = new ModalScrollBoxRenderable(renderer, {
        id: 'vivi-question-body',
        width: '100%',
        height: 6,
        flexShrink: 0,
        scrollX: false,
        scrollY: true,
        contentOptions: { width: '100%', flexDirection: 'column' },
      })
      this.heading = new TextRenderable(renderer, {
        id: 'vivi-question-heading',
        width: Math.max(1, renderer.terminalWidth - 5),
        height: 'auto',
        flexShrink: 0,
        fg: options.foreground,
        attributes: TextAttributes.BOLD,
        wrapMode: 'word',
      })
      this.choices = new BoxRenderable(renderer, {
        id: 'vivi-question-choices',
        width: '100%',
        height: 'auto',
        flexShrink: 0,
        flexDirection: 'column',
      })
      this.editorBox = new BoxRenderable(renderer, {
        id: 'vivi-question-editor-box',
        width: '100%',
        height: 2,
        flexShrink: 0,
      })
      this.editor = new TextareaRenderable(renderer, {
        id: 'vivi-question-editor',
        width: '100%',
        height: '100%',
        wrapMode: 'word',
        backgroundColor: options.background,
        focusedBackgroundColor: options.background,
        textColor: options.foreground,
        focusedTextColor: options.foreground,
        cursorColor: options.accent,
        placeholder: 'Your answer · Enter reviews; Ctrl+J adds a newline',
        keyBindings: ['return', 'kpenter'].flatMap(name => [
          { name, action: 'submit' as const },
          { name, shift: true, action: 'newline' as const },
          { name, meta: true, action: 'newline' as const },
        ]),
        onSubmit: () => this.reviewText(),
        onContentChange: () => this.changed(),
      })
      this.editor.onMouse = event => {
        if (event.type === 'down' && event.button === 0 && this.live()) {
          this.focus = 'text'
          this.editor.focus()
        }
      }
      this.editorBox.add(this.editor)
      this.actions = new BoxRenderable(renderer, {
        id: 'vivi-question-actions',
        height: 1,
        flexShrink: 0,
        flexDirection: 'row',
        gap: 1,
      })
      this.body.add(this.heading)
      this.body.add(this.choices)
      for (const child of [this.progress, this.body, this.editorBox, this.actions])
        this.box.add(child)
      this.render()
    } catch (error) {
      // Construction may fail before a child is attached to the dialog root.
      for (const node of [
        this.editor,
        this.editorBox,
        this.heading,
        this.choices,
        this.actions,
        this.progress,
        this.body,
        this.box,
      ]) {
        if (node && !node.parent && !node.isDestroyed) {
          try {
            node.destroyRecursively()
          } catch {
            /* Finish detached-widget cleanup. */
          }
        }
      }
      throw error
    }
  }

  private live(): boolean {
    return !this.disposed && this.options.ready() && this.renderer.frameId > this.frame
  }
  private current(): Draft {
    return this.drafts[this.page]!
  }
  private consume(event: KeyEvent | PasteEvent): void {
    event.preventDefault()
    event.stopPropagation()
  }
  private button(
    id: string,
    label: string,
    action: () => void,
    selected = false,
    description?: string,
    wrap = false,
  ): TextRenderable {
    const safe = this.options.safe(label, 1200).replace(/[\t\n]+/g, ' ')
    const color = selected ? this.options.selectedForeground : this.options.foreground
    const detail = description ? this.options.safe(description, 1200).replace(/[\t\n]+/g, ' ') : ''
    const content = detail
      ? new StyledText([
          { __isChunk: true, text: safe, fg: parseColor(color) },
          {
            __isChunk: true,
            text: `${this.showDescriptions ? '\n     ' : ' · '}${detail}`,
            fg: parseColor(color),
            attributes: TextAttributes.DIM,
          },
        ])
      : safe
    const node = new TextRenderable(this.renderer, {
      id,
      content,
      width: wrap ? Math.max(1, this.renderer.terminalWidth - 5) : '100%',
      height: wrap ? 'auto' : 1,
      flexShrink: 0,
      fg: color,
      bg: selected ? this.options.selectedBackground : this.options.background,
      wrapMode: wrap ? 'word' : 'none',
      selectable: false,
    })
    node.onMouse = (event: MouseEvent): void => {
      if (wrap && event.type === 'scroll') {
        this.mouse.clear()
        return
      }
      this.mouse.handle(
        event,
        node,
        id,
        this.context,
        this.live() && this.options.mouseReady(),
        action,
      )
    }
    this.options.hover.bind(node, () => this.live() && this.options.mouseReady())
    return node
  }
  private addChoice(node: TextRenderable): void {
    const row = new BoxRenderable(this.renderer, {
      id: `${node.id}-row`,
      width: '100%',
      height: 'auto',
      flexShrink: 0,
      backgroundColor: node.bg,
    })
    row.add(node)
    this.choices.add(row)
  }
  private setFocus(focus: Focus): void {
    this.focus = focus
    if (focus === 'actions' && !this.actionIndices().includes(this.action))
      this.action = this.page < this.drafts.length - 1 ? 1 : 3
    if (focus === 'choices' && this.request.questions[this.page]!.options)
      this.editorBox.visible = false
    if (focus === 'text') this.editorBox.visible = true
    if (focus === 'text' && this.editorBox.visible) this.editor.focus()
    else this.editor.blur()
    this.renderChoices()
    this.renderActions()
    this.resize()
  }
  private changed(): void {
    if (this.changing || this.disposed) return
    const raw = this.editor.plainText
    // Loading a page can notify after `changing` resets; it is not an answer edit.
    if (raw === this.current().text) return
    if (raw.length > MAX_ANSWER) {
      this.changing = true
      try {
        this.editor.setText(this.current().text)
        this.editor.gotoBufferEnd()
      } finally {
        this.changing = false
      }
      this.options.status(`Edit ignored: answer limit is ${MAX_ANSWER} characters`)
      return
    }
    const text = this.options.clean(raw)
    if (text !== raw) {
      this.changing = true
      try {
        this.editor.setText(text)
        this.editor.gotoBufferEnd()
      } finally {
        this.changing = false
      }
      this.options.status('Terminal control text removed from the answer editor')
    }
    this.current().text = text
    if (text.trim()) this.current().answer = { kind: 'text', text }
    else delete this.current().answer
    this.renderProgress()
  }
  private renderProgress(): void {
    const question = this.request.questions[this.page]!
    const answered = this.drafts.filter(draft => draft.answer).length
    const answer = this.current().answer
    this.progress.content = this.options.safe(
      `Question ${this.page + 1}/${this.drafts.length} · ${question.header} · ${answered}/${this.drafts.length} ready${answer ? (answer.kind === 'skipped' ? ' · Skipped' : ' · Answer saved') : ''}`,
      200,
    )
  }
  private renderChoices(): void {
    this.mouse.clear()
    for (const child of this.choices.getChildren()) child.destroyRecursively()
    const question = this.request.questions[this.page]!
    this.choices.visible = Boolean(question.options) && !this.editorBox.visible
    if (!question.options) return
    const answer = this.current().answer
    question.options.forEach((option, index) => {
      const selected = this.focus === 'choices' && this.selected === index
      const marker = answer?.kind === 'option' && answer.optionId === option.id ? '● ' : ''
      this.addChoice(
        this.button(
          `vivi-question-option-${index}`,
          `${selected ? '›' : ' '} ${index + 1}. ${marker}${option.label}`,
          () => this.choose(index),
          selected,
          option.description,
          true,
        ),
      )
    })
    const other = this.focus === 'choices' && this.selected === question.options.length
    this.addChoice(
      this.button(
        'vivi-question-other',
        `${other ? '›' : ' '} ${question.options.length + 1}. ${answer?.kind === 'text' ? '● ' : ''}Type your own answer`,
        () => this.choose(question.options!.length),
        other,
        undefined,
        true,
      ),
    )
  }
  private actionNames(): string[] {
    return ['Prev', 'Next', 'Skip', 'Submit', 'Cancel']
  }
  private actionIndices(): number[] {
    return [
      ...(this.page > 0 ? [0] : []),
      ...(this.page < this.drafts.length - 1 ? [1] : []),
      2,
      3,
      4,
    ]
  }
  private renderActions(): void {
    this.mouse.clear()
    for (const child of this.actions.getChildren()) child.destroyRecursively()
    const width = Math.max(1, this.renderer.terminalWidth - 4)
    this.actions.visible = width >= 27
    const compact = width < 45
    const names = compact ? ['‹', '›', 'Skip', 'Submit', 'Cancel'] : this.actionNames()
    names.forEach((name, index) => {
      const label = `${this.focus === 'actions' && this.action === index ? '›' : ' '}${name}`
      const button = this.button(
        `vivi-question-${this.actionNames()[index]!.toLowerCase()}`,
        label,
        () => this.activate(index, true),
        this.focus === 'actions' && this.action === index,
      )
      button.width = label.length
      button.visible = this.actionIndices().includes(index)
      this.actions.add(button)
    })
  }
  private choose(index: number): void {
    if (!this.live()) return
    const question = this.request.questions[this.page]!
    const option = question.options?.[index]
    this.selected = index
    if (option) {
      this.current().answer = { kind: 'option', optionId: option.id }
      this.focus = 'actions'
      this.action = this.page < this.drafts.length - 1 ? 1 : 3
      this.editor.blur()
      this.editorBox.visible = false
    } else {
      if (this.current().text.trim())
        this.current().answer = { kind: 'text', text: this.current().text }
      else delete this.current().answer
      this.editorBox.visible = true
      this.setFocus('text')
    }
    this.renderProgress()
    this.renderChoices()
    this.renderActions()
    this.resize()
  }
  private reviewText(): void {
    if (!this.live() || this.focus !== 'text') return
    this.changed()
    this.action = this.page < this.drafts.length - 1 ? 1 : 3
    this.setFocus('actions')
  }
  private activate(index: number, mouse = false): void {
    if (!this.live()) return
    if (index === 0 || index === 1) {
      const page = this.page + (index === 0 ? -1 : 1)
      if (page < 0 || page >= this.drafts.length) return
      this.page = page
      this.render()
      return
    }
    if (index === 2) {
      this.current().answer = { kind: 'skipped' }
      this.editor.blur()
      this.focus = 'actions'
      this.action = this.page < this.drafts.length - 1 ? 1 : 3
      this.renderProgress()
      this.renderChoices()
      this.renderActions()
      return
    }
    if (index === 4) {
      this.options.finish({ requestId: this.request.requestId, status: 'cancelled' }, mouse)
      return
    }
    if (this.drafts.some(draft => !draft.answer)) {
      this.options.status('Answer or explicitly Skip every question before Submit')
      return
    }
    this.options.finish(
      {
        requestId: this.request.requestId,
        status: 'answered',
        answers: this.request.questions.map((question, page) => ({
          id: question.id,
          answer: this.drafts[page]!.answer!,
        })),
      },
      mouse,
    )
  }
  private render(): void {
    this.context = {}
    this.mouse.clear()
    this.frame = this.renderer.frameId
    const question = this.request.questions[this.page]!,
      draft = this.current()
    this.body.scrollTo(0)
    this.heading.content = this.options.safe(question.question, 1200)
    this.focus = !question.options || draft.answer?.kind === 'text' ? 'text' : 'choices'
    this.selected =
      draft.answer?.kind === 'option'
        ? question.options!.findIndex(
            option => option.id === (draft.answer as { kind: 'option'; optionId: string }).optionId,
          )
        : 0
    this.changing = true
    try {
      this.editor.setText(draft.text)
      this.editor.gotoBufferEnd()
    } finally {
      this.changing = false
    }
    this.editorBox.visible = this.focus === 'text'
    this.renderProgress()
    this.renderChoices()
    this.renderActions()
    this.resize()
    this.setFocus(this.focus)
  }
  resize(): void {
    if (this.disposed) return
    this.mouse.clear()
    const height = Math.max(5, Math.min(14, this.options.availableHeight()))
    // Reserve both borders, progress and the action row. Renderable height getters
    // still describe the previous layout until Yoga runs, so use the new sizes.
    const question = this.request.questions[this.page]!
    const count = this.choices.visible ? question.options!.length + 1 : 0
    const width = Math.max(1, this.renderer.terminalWidth - 4)
    const headingLines = Math.max(
      1,
      Math.min(3, Math.ceil([...this.options.safe(question.question, 1200)].length / width)),
    )
    const descriptions = this.choices.visible
      ? question.options!.filter(option => option.description).length
      : 0
    this.showDescriptions = descriptions > 0 && height >= 4 + count + headingLines + descriptions
    const choices = count + (this.showDescriptions ? descriptions : 0)
    const fixed = 4 + choices
    const heading = Math.max(
      1,
      Math.min(headingLines + 1, 3, height - fixed - (this.editorBox.visible ? 1 : 0)),
    )
    const editor = this.editorBox.visible ? Math.max(1, Math.min(4, height - fixed - heading)) : 0
    // The body wraps at its actual viewport width (including wide Unicode) and
    // can scroll independently; never clip the only copy of question metadata.
    const body = Math.max(1, Math.min(height - 4 - editor, heading + choices))
    // Give text a concrete wrap width: OpenTUI's percent-width text can retain
    // its pre-scrollbar width and lose the final cell behind the viewport.
    this.heading.width = Math.max(1, this.renderer.terminalWidth - 5)
    this.body.height = body
    this.editorBox.height = Math.max(1, editor)
    this.box.height = 4 + body + editor
    this.box.bottomTitle = 'PgUp/PgDn scroll'
    this.renderChoices()
    this.renderActions()
  }
  handlePaste(event: PasteEvent): void {
    this.consume(event)
    this.mouse.clear()
    if (!this.live() || this.focus !== 'text') return
    const text = this.options.clean(decodePasteBytes(event.bytes))
    if (this.editor.plainText.length + text.length > MAX_ANSWER) {
      this.options.status(`Paste ignored: answer limit is ${MAX_ANSWER} characters`)
      return
    }
    this.editor.insertText(text)
    this.changed()
  }
  handleKey(key: KeyEvent): void {
    this.mouse.clear()
    if (key.name === 'escape') {
      this.consume(key)
      this.options.finish({ requestId: this.request.requestId, status: 'cancelled' })
      return
    }
    if (!this.live()) {
      this.consume(key)
      return
    }
    if (
      key.ctrl &&
      ['return', 'kpenter'].includes(key.name) &&
      !key.repeated &&
      key.eventType !== 'repeat'
    ) {
      this.consume(key)
      this.activate(3)
      return
    }
    if (
      ['pageup', 'pagedown'].includes(key.name) &&
      !key.ctrl &&
      !key.meta &&
      !key.super &&
      !key.hyper
    ) {
      this.consume(key)
      this.body.scrollBy((key.name === 'pageup' ? -1 : 1) * Math.max(1, this.body.height - 1))
      return
    }
    if (key.name === 'tab' && !key.ctrl && !key.meta && !key.super && !key.hyper) {
      this.consume(key)
      const focuses: Focus[] = [
        ...(this.request.questions[this.page]!.options ? ['choices' as const] : []),
        ...(this.current().answer?.kind === 'text' ||
        !this.request.questions[this.page]!.options ||
        this.editorBox.visible
          ? ['text' as const]
          : []),
        'actions',
      ]
      this.setFocus(
        focuses[
          (focuses.indexOf(this.focus) + (key.shift ? -1 : 1) + focuses.length) % focuses.length
        ]!,
      )
      return
    }
    if (this.focus === 'text') {
      if ((!key.ctrl && key.name === 'linefeed') || (key.ctrl && key.name === 'j')) {
        this.consume(key)
        this.editor.insertText('\n')
        this.changed()
        return
      }
      if (
        (key.ctrl && !['a', 'b', 'e', 'f', 'h', 'k', 'u', 'w', 'z'].includes(key.name)) ||
        key.super ||
        key.hyper
      )
        this.consume(key)
      return
    }
    this.consume(key)
    if (
      key.ctrl ||
      key.meta ||
      key.super ||
      key.hyper ||
      key.repeated ||
      key.eventType === 'repeat'
    )
      return
    if (['left', 'up', 'right', 'down', 'home', 'end'].includes(key.name)) {
      const actions = this.actionIndices()
      const count =
        this.focus === 'choices'
          ? this.request.questions[this.page]!.options!.length + 1
          : actions.length
      const current = this.focus === 'choices' ? this.selected : this.action
      const position = this.focus === 'choices' ? current : actions.indexOf(current)
      const next =
        key.name === 'home'
          ? 0
          : key.name === 'end'
            ? count - 1
            : (position + (['left', 'up'].includes(key.name) ? -1 : 1) + count) % count
      if (this.focus === 'choices') {
        this.selected = next
        this.body.scrollChildIntoView(
          next === count - 1 ? 'vivi-question-other' : `vivi-question-option-${next}`,
        )
      } else this.action = actions[next]!
      this.renderChoices()
      this.renderActions()
      return
    }
    if (['return', 'kpenter', 'linefeed', 'space'].includes(key.name) && !key.shift) {
      if (this.focus === 'choices') this.choose(this.selected)
      else this.activate(this.action)
    }
  }
  /** Terminal focus transitions interrupt any incomplete mouse gesture. */
  resetGesture(): void {
    this.mouse.clear()
  }
  redact(): void {
    if (!this.disposed) {
      this.renderProgress()
      this.heading.content = this.options.safe(this.request.questions[this.page]!.question, 1200)
      this.renderChoices()
    }
  }
  close(): void {
    if (this.disposed) return
    this.disposed = true
    this.mouse.clear()
    this.editor.blur()
    this.box.destroyRecursively()
    for (const draft of this.drafts) {
      draft.text = ''
      delete draft.answer
    }
  }
}
