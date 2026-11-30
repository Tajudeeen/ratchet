# Getting the first yes

The code is not the bottleneck. Distribution is. This file is the motion that
turns "nobody needs this" into "one team uses it".

## The one question

> Which person would install this in the next 30 days?

If you cannot name a person, repo, or DM thread, stop building. Not because the
code is wrong, but because you are guessing at a buyer.

## Who actually has the problem

You are looking for someone who **already** runs agents that spend money, and
already feels this pain:

- They hold **one treasury** (Safe or hot wallet) and run **several agents** off it.
- They have already been burned by, or actively fear, an agent overspending,
  looping, or retrying a payment.
- Their current control is "give the agent a small wallet" or "watch the logs",
  and they know it is not enough.
- They cannot use a hosted payment processor because the agent pays **on-chain**
  or to counterparties they choose at runtime.

If they do not run agents with money, they are not a customer yet. Do not pitch them.

## Where to find three of them

1. **Safe/Zodiac users.** Search GitHub for repos that enable a Zodiac module or
   an allowance module. Those teams already chose on-chain permissions.
2. **Agent framework issue trackers.** Coinbase AgentKit, Eliza, CrewAI, LangChain
   agent repos — look for issues asking about spend limits or wallet safety.
3. **Hackathon Discords** for agent/infra tracks. People building agent payments
   are your peers, not customers — but their users are.

## The message

Short, specific, no pitch deck:

```
Hey — I saw you're running <agent> against a shared <Safe/wallet>.

Quick question: when an agent overspends or retries a payment, what stops it today?

I built a Safe module that enforces per-session caps, expiry, and revocation
on-chain, and verifies the exact amount left the Safe and arrived at the payee
on every payment. No custody — funds stay in your Safe.

If overspend is a real problem for you, I'd like 15 minutes to see whether the
module fits how you already run things. If it isn't, I'd rather know that now.
```

That is the whole pitch. It asks about their problem before describing yours.

## The discovery call (15 minutes)

Ask, in this order, and write down the answers verbatim:

1. "Walk me through how an agent pays today." (Look for: manual approval, small
   hot wallet, no limits.)
2. "What happened the last time one overspent or double-paid?" (Look for: a real
   incident, a near miss, or a homemade script.)
3. "What do you use today to stop it?" (If the answer is "nothing" or "a script",
   that is your opening.)
4. "Would you install a module on your Safe this week if it solved it?"
5. "What would make you uninstall it?" (This tells you the real bar.)

If question 4 gets a "yes", ask them to do it on testnet with you, live.

## The bar for "yes, it competes"

You have a yes when all three are true:

- **One team installed the module** on a Safe they control.
- **One real payment** settled through it, with the exact-delta check passing.
- **They kept it installed** for a week without asking you to change the model.

Anything less is interest, not adoption. Do not count stars, DMs, or "this is
cool" as a yes.

## What to build next, in order

Only build the next item after the previous one is true:

1. Module installable on a real Safe (done: `contracts/RatchetModule.sol`).
2. One team installs it and settles one payment.
3. A one-command install script for the module + first session.
4. A read-only dashboard: sessions, remaining caps, last settlements.
5. Only then: framework adapters and an SDK for the module.

## What not to do

- Do not build a chain. Do not chase Aevum-specific features. The chain is a
  sandbox; adoption happens where users already are.
- Do not add features to beat Safe's role system on breadth. Compete on the one
  thing they do not check: exact two-sided settlement.
- Do not write more README. Send the message.