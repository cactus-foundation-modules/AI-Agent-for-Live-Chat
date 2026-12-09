import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fakeContext } from './fake-context'
import type { ToolContext } from './registry'

const chat = vi.hoisted(() => ({ askForColleague: vi.fn(async () => true) }))
const db = vi.hoisted(() => ({ enterWaiting: vi.fn(async () => new Date('2026-11-24T12:03:00Z')), setCallbackWanted: vi.fn() }))
const timer = vi.hoisted(() => ({ scheduleHandoverCheck: vi.fn() }))
const callbacks = vi.hoisted(() => ({ saveCallback: vi.fn(async () => 'cb1') }))
const unanswered = vi.hoisted(() => ({ recordUnanswered: vi.fn() }))

vi.mock('@/modules/chat/lib/responder-api', () => chat)
vi.mock('../conversations', () => db)
vi.mock('../handover', () => timer)
vi.mock('../callbacks', () => callbacks)
vi.mock('../unanswered', () => unanswered)

const { flagNotGenuine, handToColleague, noteUnanswered, saveCallbackTool, visitorTyped } = await import('./conversation-tools')
const { dispatchTool } = await import('./registry')
// The 2a tools on their own: the full list (lib/tools/index.ts) reaches the
// shop and is pinned in tool-list.test.ts.
const TOOLS = [handToColleague, flagNotGenuine, saveCallbackTool, noteUnanswered]

function ctx(over: Partial<ToolContext> = {}, state = 'auto'): ToolContext {
  return fakeContext(over, state)
}

beforeEach(() => vi.clearAllMocks())

describe('hand_to_colleague', () => {
  it('with somebody online: asks for a colleague, starts the clock and tells the model what to say', async () => {
    const c = ctx()
    const done = await dispatchTool(TOOLS, 'hand_to_colleague', '{"reason":"wants to change the delivery address on an order"}', c)
    expect(done.ok).toBe(true)
    expect(chat.askForColleague).toHaveBeenCalledWith('c1')
    expect(db.enterWaiting).toHaveBeenCalledWith('c1', 180)
    expect(timer.scheduleHandoverCheck).toHaveBeenCalledWith('c1', new Date('2026-11-24T12:03:00Z'))
    expect(c.effects.handedOver).toBe(true)
    expect(String(done.result.message)).toMatch(/fetching a colleague/)
  })

  it('with nobody in: hands nothing over, owes nothing, and has the model offer a callback once', async () => {
    const done = await dispatchTool(TOOLS, 'hand_to_colleague', '{"reason":"a refund for a damaged desk"}', ctx({ online: false }))
    expect(done.ok).toBe(false)
    expect(done.result.nobodyIn).toBe(true)
    expect(chat.askForColleague).not.toHaveBeenCalled()
    // Learned live: flagging the chat as owed a callback had the model ask for
    // details on every turn after, however often the visitor said no.
    expect(db.setCallbackWanted).not.toHaveBeenCalled()
    expect(String(done.result.message)).toMatch(/offer, once/)
    expect(String(done.result.message)).toMatch(/Only if they say yes/)
  })

  it('does not ask twice', async () => {
    await dispatchTool(TOOLS, 'hand_to_colleague', '{"reason":"x"}', ctx({}, 'waiting'))
    expect(chat.askForColleague).not.toHaveBeenCalled()
  })
})

describe('a request for a person that does not say what it is about', () => {
  // Learned live: "I'd like to speak to someone about a potential order" went
  // straight to a callback, when the assistant could have helped there and then.
  const vague = 'I\'d like to speak to someone about a potential order'

  it('hand_to_colleague refuses once and has the model ask what it is about', async () => {
    const done = await dispatchTool(TOOLS, 'hand_to_colleague', '{"reason":"visitor wants to speak to someone about a potential order"}', ctx({ visitorText: vague }))
    expect(done.ok).toBe(false)
    expect(chat.askForColleague).not.toHaveBeenCalled()
    expect(String(done.result.message)).toMatch(/ask what it is about/)
  })

  it('save_callback refuses once too, even with the visitor\'s yes', async () => {
    const done = await dispatchTool(TOOLS, 'save_callback', '{"visitor_agreed":"yes please","email":"sam@example.com","about":"wants a callback"}', ctx({ visitorText: `${vague}\nyes please` }))
    expect(done.ok).toBe(false)
    expect(callbacks.saveCallback).not.toHaveBeenCalled()
  })

  it('goes through once the assistant has asked and they still want a person', async () => {
    const asked = ctx({ visitorText: 'I want a human\njust get me a human' })
    asked.row.toolLog = [{ tool: 'hand_to_colleague', at: '2026-12-09T12:00:00Z', ms: 1, args: 'reason: wants a human', ok: false }]
    const done = await dispatchTool(TOOLS, 'hand_to_colleague', '{"reason":"wants a human"}', asked)
    expect(done.ok).toBe(true)
    expect(chat.askForColleague).toHaveBeenCalledWith('c1')
  })

  it('goes through when the visitor already said what it is about', async () => {
    const done = await dispatchTool(TOOLS, 'hand_to_colleague', '{"reason":"wants a person"}', ctx({ visitorText: 'my order 10234 arrived with a broken leg, I want a person' }))
    expect(done.ok).toBe(true)
  })
})

describe('flag_not_genuine', () => {
  it('ends the turn and leaves the reason for the runner', async () => {
    const c = ctx()
    const done = await dispatchTool(TOOLS, 'flag_not_genuine', '{"reason":"abuse"}', c)
    expect(done.stop).toBe(true)
    expect(c.effects.notGenuine).toBe('abuse')
  })
})

describe('save_callback', () => {
  it('saves a callback with a real-looking address once the visitor has said yes', async () => {
    const c = ctx({ visitorText: 'can someone email me about ten desks\nYes please!' })
    const done = await dispatchTool(TOOLS, 'save_callback', '{"visitor_agreed":"yes please","name":"Sam","email":"sam@example.com","about":"A quote for ten desks"}', c)
    expect(done.ok).toBe(true)
    expect(callbacks.saveCallback).toHaveBeenCalledWith({ conversationId: 'c1', name: 'Sam', email: 'sam@example.com', about: 'A quote for ten desks', source: 'tool' })
    expect(db.setCallbackWanted).toHaveBeenCalledWith('c1', false)
    expect(c.effects.callbackSaved).toBe(true)
    expect(done.summary).not.toContain('sam@example.com')
  })

  it('uses the email already in the chat\'s contact box instead of asking again', async () => {
    const c = ctx({ visitorText: 'yes please', visitorEmail: 'sam@example.com', visitorName: 'Sam' })
    const done = await dispatchTool(TOOLS, 'save_callback', '{"visitor_agreed":"yes please","about":"Cable trays"}', c)
    expect(done.ok).toBe(true)
    expect(callbacks.saveCallback).toHaveBeenCalledWith({ conversationId: 'c1', name: 'Sam', email: 'sam@example.com', about: 'Cable trays', source: 'tool' })
    expect(String(done.result.message)).toMatch(/details already on file/)
  })

  it('asks for an address only when none is on file', async () => {
    const done = await dispatchTool(TOOLS, 'save_callback', '{"visitor_agreed":"yes please","about":"A quote for ten desks"}', ctx({ visitorText: 'yes please' }))
    expect(done.ok).toBe(false)
    expect(String(done.result.message)).toMatch(/no email address on file/)
    expect(callbacks.saveCallback).not.toHaveBeenCalled()
  })

  it('refuses an address that is not one', async () => {
    const done = await dispatchTool(TOOLS, 'save_callback', '{"visitor_agreed":"yes","name":"Sam","email":"sam at example","about":""}', ctx({ visitorText: 'yes' }))
    expect(done.ok).toBe(false)
    expect(callbacks.saveCallback).not.toHaveBeenCalled()
  })

  it('saves nothing without a yes, or with a yes the visitor never typed (the live-site bug)', async () => {
    const visitorText = 'no im testing you\nstop requesting call backs which i havent asked for'
    for (const agreed of [undefined, '', 'yes please']) {
      const args = JSON.stringify({ ...(agreed === undefined ? {} : { visitor_agreed: agreed }), name: 'Chris', email: 'chris@example.com', about: 'x' })
      const done = await dispatchTool(TOOLS, 'save_callback', args, ctx({ visitorText }))
      expect(done.ok).toBe(false)
      expect(String(done.result.message)).toMatch(/nothing has been passed on/)
    }
    expect(callbacks.saveCallback).not.toHaveBeenCalled()
  })
})

describe('visitorTyped', () => {
  it('finds the words in what the visitor wrote, case and punctuation aside, as whole words', () => {
    expect(visitorTyped('Hi\nYes, please!', 'yes please')).toBe(true)
    expect(visitorTyped('yesterday please', 'yes please')).toBe(false)
    expect(visitorTyped('no thanks', 'yes')).toBe(false)
    expect(visitorTyped('anything', '  ')).toBe(false)
  })
})

describe('note_unanswered', () => {
  it('records the question', async () => {
    const done = await dispatchTool(TOOLS, 'note_unanswered', '{"question":"Do you ship to Jersey?"}', ctx())
    expect(done.ok).toBe(true)
    expect(unanswered.recordUnanswered).toHaveBeenCalledWith('c1', 'Do you ship to Jersey?')
  })
})
