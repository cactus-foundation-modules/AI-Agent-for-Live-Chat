import { isPlausibleEmail, visitorWroteEmail } from './contact-text'
import { signUpForRestock } from './shop/back-in-stock'
import type { ToolContext, ToolResult } from './tools/registry'

// ---------------------------------------------------------------------------
// notify_back_in_stock: the shop's own "email me when it is back" alert, taken
// in the chat for a visitor who wants something that has sold out
// (lib/shop/back-in-stock.ts does the shop side).
//
// The email it leads to goes to the visitor later, so it is held to the same
// rules as anything else the assistant sends them: their yes in their own
// words, and only to an address they typed in this chat themselves, gave Live
// Chat's form, or that belongs to their account. Nothing is sent now, so it
// does not count against the chat's email limit.
// ---------------------------------------------------------------------------

export async function takeRestockAlert(ctx: ToolContext, input: { productId: string; email: string | null }): Promise<ToolResult> {
  const given = (input.email ?? '').trim().toLowerCase()
  const known = [ctx.visitorEmail, ctx.member?.email].filter((e): e is string => !!e).map((e) => e.trim().toLowerCase())
  const email = given || known[0] || ''
  if (!email || !isPlausibleEmail(email)) return { ok: false, message: 'The alert needs an email address. Ask them to type the address they want to be told at.' }
  if (given && !visitorWroteEmail(ctx.visitorText, given) && !known.includes(given)) {
    return { ok: false, message: 'An alert can only go to an email address the visitor has typed in this chat themselves. Ask them to type it.' }
  }

  let result
  try {
    result = await signUpForRestock(input.productId, email, ctx.member?.id ?? null)
  } catch {
    return { ok: false, message: 'The alert could not be set up just now. Say so, and offer to take their details for a callback instead.' }
  }
  if (!result.ok) {
    switch (result.reason) {
      case 'needs_variation':
        return { ok: false, message: `${result.product ?? 'That product'} is sold in options, and the alert is for one of them. Find out which option they want, call get_product with it, and pass that variation's own id.` }
      case 'in_stock':
        return { ok: false, message: `${result.product ?? 'That'} can be ordered now, so there is nothing to wait for. Tell them, and do not say an alert was set up.` }
      default:
        return { ok: false, message: 'That product could not be found. Use the exact id from get_product (a variation\'s own id where it has options).' }
    }
  }
  return {
    ok: true,
    message: `Done: the shop will email them once ${result.product} is back in stock.${result.dueBack ? ` It is due back on ${result.dueBack}.` : ''} Tell them, in a sentence. Never promise the date.`,
  }
}
