import Image from 'next/image';
import Link from 'next/link';
import { ArrowDown, ArrowRight, Check, FileCheck2, LockKeyhole, Menu, ShieldCheck } from 'lucide-react';

const workflow = [
  {
    number: '01',
    title: 'Define the task',
    copy: 'Start from a scoped prompt and an approved project snapshot. Your original intent stays attached to the run.',
    icon: FileCheck2,
  },
  {
    number: '02',
    title: 'Run in isolation',
    copy: 'The agent works in a bounded workspace with a defined time and spend limit, separate from your local files.',
    icon: LockKeyhole,
  },
  {
    number: '03',
    title: 'Record and review',
    copy: 'Independent evidence and checks inform an audit. Incomplete or blocked checks keep the release locked.',
    icon: ShieldCheck,
  },
  {
    number: '04',
    title: 'Approve the exact change',
    copy: 'A person reviews the artifact. Your CLI verifies the approved patch and checks for local conflicts before applying it.',
    icon: Check,
  },
];

const proposalPlans = [
  {
    name: 'Preview',
    price: '$0',
    cadence: 'for product evaluation',
    description: 'Learn the workflow before enabling live execution.',
    features: ['Product and workflow overview', 'No live agent runs', 'No payment details required'],
  },
  {
    name: 'Solo',
    price: '$19',
    cadence: 'per workspace / month',
    description: 'A proposed starting point for one developer.',
    features: ['1 member', 'Up to 3 projects', 'Usage billed separately'],
  },
  {
    name: 'Team',
    price: '$79',
    cadence: 'per workspace / month',
    description: 'A proposed plan for a small team reviewing work together.',
    features: ['Up to 5 members', 'Shared review workflow', 'Usage billed separately'],
    featured: true,
  },
];

function Logo({ footer = false }: { footer?: boolean }) {
  return (
    <Link className={footer ? 'landing-brand landing-brand-footer' : 'landing-brand'} href="/" aria-label="AgentSeal home">
      <Image className="landing-logo" src="/agentseal-logo.png" alt="AgentSeal logo" width={52} height={54} priority={!footer} />
      <span>AgentSeal</span>
    </Link>
  );
}

function FlowIllustration() {
  return (
    <div className="landing-visual" aria-hidden="true">
      <div className="landing-visual-grid" />
      <svg className="landing-flow-lines" viewBox="0 0 620 390" fill="none" preserveAspectRatio="none">
        <path className="landing-flow-base" d="M90 110H248C282 110 282 195 316 195H530" />
        <path className="landing-flow-dash" d="M90 110H248C282 110 282 195 316 195H530" />
        <path className="landing-flow-base landing-flow-secondary" d="M90 284H235C280 284 280 195 316 195" />
      </svg>
      <div className="landing-flow-card landing-flow-card-task">
        <span className="landing-flow-icon"><FileCheck2 size={17} /></span>
        <span><strong>Scoped task</strong><small>Intent and project snapshot</small></span>
      </div>
      <div className="landing-flow-card landing-flow-card-recorder">
        <span className="landing-flow-icon"><LockKeyhole size={17} /></span>
        <span><strong>Independent evidence</strong><small>Events and checks</small></span>
      </div>
      <div className="landing-flow-card landing-flow-card-review">
        <span className="landing-flow-icon landing-flow-icon-green"><ShieldCheck size={18} /></span>
        <span><strong>Human review</strong><small>Exact artifact approval</small></span>
      </div>
      <div className="landing-visual-caption"><span className="landing-caption-dot" /> A controlled path from prompt to approved patch</div>
      <span className="landing-orbit landing-orbit-one" />
      <span className="landing-orbit landing-orbit-two" />
    </div>
  );
}

export default function HomePage() {
  return (
    <div className="landing-page">
      <a className="landing-skip-link" href="#main-content">Skip to content</a>
      <header className="landing-header">
        <div className="landing-header-inner">
          <Logo />
          <nav className="landing-desktop-nav" aria-label="Main navigation">
            <a href="#workflow">How it works</a>
            <a href="#security">Security</a>
            <a href="#pricing">Pricing</a>
          </nav>
          <div className="landing-header-actions">
            <Link className="landing-signin" href="/sign-in">Sign in</Link>
            <a className="landing-button landing-button-small" href="#workflow">Explore the workflow <ArrowRight size={16} /></a>
          </div>
          <details className="landing-mobile-menu">
            <summary aria-label="Open navigation menu"><Menu size={21} /><span className="landing-sr-only">Open navigation menu</span></summary>
            <nav aria-label="Mobile navigation">
              <a href="#workflow">How it works</a>
              <a href="#security">Security</a>
              <a href="#pricing">Pricing</a>
              <Link href="/sign-in">Sign in</Link>
            </nav>
          </details>
        </div>
      </header>

      <main id="main-content">
        <section className="landing-hero" aria-labelledby="hero-title">
          <div className="landing-hero-wash" aria-hidden="true" />
          <div className="landing-container landing-hero-grid">
            <div className="landing-hero-copy">
              <p className="landing-eyebrow"><span className="landing-eyebrow-mark"><ShieldCheck size={15} /></span> Secure coding workspace</p>
              <h1 id="hero-title">Let coding agents work.<br /><span>Keep control of every change.</span></h1>
              <p className="landing-hero-lede">AgentSeal gives coding agents a bounded workspace, records their work independently, and keeps a person in control of what gets released.</p>
              <div className="landing-hero-actions">
                <a className="landing-button" href="#workflow">See how it works <ArrowDown size={17} /></a>
                <Link className="landing-button-secondary" href="/sign-in">Sign in <ArrowRight size={16} /></Link>
              </div>
              <p className="landing-availability">Early access · Sign-in requires an existing workspace account</p>
              <div className="landing-hero-principles" aria-label="Product principles">
                <span><Check size={15} /> Human approval</span>
                <span><Check size={15} /> Scoped execution</span>
                <span><Check size={15} /> Safe local pull</span>
              </div>
            </div>
            <FlowIllustration />
          </div>
          <div className="landing-hero-bottom-line" aria-hidden="true" />
        </section>

        <section id="workflow" className="landing-section landing-workflow" aria-labelledby="workflow-title">
          <div className="landing-container">
            <div className="landing-section-heading">
              <p className="landing-eyebrow">A reviewable workflow</p>
              <h2 id="workflow-title">From original prompt to approved patch.</h2>
              <p>Each step preserves the boundary between agent output and changes a human accepts.</p>
            </div>
            <ol className="landing-steps">
              {workflow.map((step) => {
                const Icon = step.icon;
                return (
                  <li className="landing-step" key={step.number}>
                    <div className="landing-step-top"><span className="landing-step-number">{step.number}</span><span className="landing-step-icon"><Icon size={19} /></span></div>
                    <h3>{step.title}</h3>
                    <p>{step.copy}</p>
                  </li>
                );
              })}
            </ol>
          </div>
        </section>

        <section id="security" className="landing-security" aria-labelledby="security-title">
          <div className="landing-container landing-security-grid">
            <div>
              <p className="landing-eyebrow landing-eyebrow-light">Built around control</p>
              <h2 id="security-title">The agent can propose.<br /><span>Your reviewer decides.</span></h2>
            </div>
            <div className="landing-security-copy">
              <p>AgentSeal is designed so agent output alone cannot authorize a release. Checks, evidence coverage, and a human decision all matter.</p>
              <ul>
                <li><Check size={17} /> Hard failures and unknown checks block approval.</li>
                <li><Check size={17} /> Approval binds to the exact reviewed artifact.</li>
                <li><Check size={17} /> The local CLI checks signatures, base state, and conflicts before applying.</li>
              </ul>
            </div>
            <div className="landing-security-ribbon" aria-hidden="true"><span>Intent</span><i /><span>Evidence</span><i /><span>Human review</span><i /><span>Approved patch</span></div>
          </div>
        </section>

        <section id="pricing" className="landing-section landing-pricing" aria-labelledby="pricing-title">
          <div className="landing-container">
            <div className="landing-section-heading landing-pricing-heading">
              <p className="landing-eyebrow">Clear, separate line items</p>
              <h2 id="pricing-title">Proposed subscription plans.<br /><span>Usage stays visible.</span></h2>
              <p>Subscriptions are a pricing proposal, not a live offer. Task execution uses separate metered credits.</p>
            </div>
            <div className="landing-proposal-note"><span className="landing-proposal-dot" /> Proposed subscriptions · not currently available for purchase</div>
            <div className="landing-plans">
              {proposalPlans.map((plan) => (
                <article className={`landing-plan${plan.featured ? ' landing-plan-featured' : ''}`} key={plan.name}>
                  {plan.featured && <span className="landing-plan-ribbon">For small teams</span>}
                  <h3>{plan.name}</h3>
                  <p className="landing-plan-description">{plan.description}</p>
                  <p className="landing-plan-price"><strong>{plan.price}</strong><span>{plan.cadence}</span></p>
                  <ul>{plan.features.map((feature) => <li key={feature}><Check size={16} />{feature}</li>)}</ul>
                  <p className="landing-plan-note">Proposed only · final limits and availability to be confirmed</p>
                </article>
              ))}
            </div>

            <div className="landing-usage-panel">
              <div className="landing-usage-intro">
                <div className="landing-usage-icon"><LockKeyhole size={19} /></div>
                <div><p className="landing-eyebrow">Current usage rates</p><h3>Pay for measured work.</h3></div>
                <p className="landing-usage-description">These rates are separate from any future subscription. Reservations are estimates; final charges use measured execution and performed closeout work.</p>
              </div>
              <div className="landing-rate-list" role="list" aria-label="Current task usage rates">
                <div className="landing-rate-row" role="listitem"><span>Active runtime</span><strong>$0.20 <small>per active hour</small></strong></div>
                <div className="landing-rate-row" role="listitem"><span>Audit</span><strong>$0.08 <small>per audit performed</small></strong></div>
                <div className="landing-rate-row" role="listitem"><span>Shutdown</span><strong>$0.02 <small>per started run</small></strong></div>
              </div>
              <div className="landing-usage-example"><span>75-minute default reservation estimate</span><strong>$0.35</strong><small>Unused reserved credits are released after settlement.</small></div>
            </div>
            <p className="landing-pricing-footnote">Rates shown are the current local billing defaults. Provider availability, live execution, and proposed subscription plans are subject to setup and approval.</p>
          </div>
        </section>

        <section className="landing-faq landing-section" aria-labelledby="faq-title">
          <div className="landing-container landing-faq-grid">
            <div className="landing-section-heading">
              <p className="landing-eyebrow">Good to know</p>
              <h2 id="faq-title">Questions before you start?</h2>
              <p>AgentSeal is in early access. The page distinguishes implemented usage rules from proposed subscription tiers.</p>
            </div>
            <div className="landing-faq-list">
              <details><summary>Does an agent publish changes automatically?</summary><p>No. A human review is required, and the local CLI validates the approved patch before applying it.</p></details>
              <details><summary>Are the subscription prices live?</summary><p>No. The Preview, Solo, and Team prices are a proposal for discussion. Subscriptions are not currently available for purchase.</p></details>
              <details><summary>How is task usage charged?</summary><p>Current defaults charge measured active runtime, an audit when performed, and shutdown after a run starts. The 75-minute reservation estimate is $0.35; the final amount depends on measured work.</p></details>
              <details><summary>Can I sign up from this page?</summary><p>Not yet. Sign-in is available for existing workspace accounts; new workspace access is not self-serve at this stage.</p></details>
            </div>
          </div>
        </section>
      </main>

      <footer className="landing-footer">
        <div className="landing-container landing-footer-inner">
          <div><Logo footer /><p>Controlled execution. Independent evidence. Human-approved changes.</p></div>
          <nav aria-label="Footer navigation"><a href="#workflow">Workflow</a><a href="#security">Security</a><a href="#pricing">Pricing</a><Link href="/sign-in">Sign in</Link></nav>
          <p className="landing-footer-status">Early access · Some live integrations require setup and verification.</p>
        </div>
      </footer>
    </div>
  );
}
