---
title: Base rates in screening - why a 99% sensitive test still misses
styles:
  background: "#F1F4F9"
  color: "#1E2738"
  h2:
    color: "#3B527A"
  blocks:
    background: "#E4EAF4"
    color: "#1E2738"
  chart:
    accent: "#3B5FA8"
---

# Base rates in screening: why a 99% sensitive test still misses

A screening test detects 99% of true cases (sensitivity) and clears 95% of healthy people (specificity). When the condition affects 1% of the screened population, a positive result still means the person is more than four times as likely to be healthy as affected.

## Bayes' theorem in counts and odds

Let $D$ be the event that the condition is present, with prevalence $p = P(D)$, sensitivity $s = P(+ \mid D)$ and specificity $c = P(- \mid \neg D)$. The positive predictive value is:

$$
P(D \mid +) = \frac{s\,p}{s\,p + (1 - c)(1 - p)}
$$

Dividing numerator and denominator by $(1 - c)(1 - p)$ gives the posterior-odds form:

$$
\frac{P(D \mid +)}{P(\neg D \mid +)} = \underbrace{\frac{s}{1 - c}}_{\text{LR}^+} \cdot \underbrace{\frac{p}{1 - p}}_{\text{prior odds}}
$$

With $s = 0.99$, $c = 0.95$ and $p = 0.01$, the positive likelihood ratio is $\text{LR}^+ = 19.8$, while the prior odds are $1/99$. Their product is $0.20$, which corresponds to a probability of $0.20 / 1.20 = 16.67\%$.

## How prevalence shifts positive predictive value

~~~chart
{
  "type": "line",
  "title": "Positive predictive value (%) vs prevalence (99% sensitivity, 95% specificity)",
  "labels": ["0.1%", "0.5%", "1%", "2%", "5%", "10%", "20%"],
  "datasets": [
    {"label": "PPV (%)", "values": [1.9, 9.0, 16.7, 28.8, 51.0, 68.8, 83.2]}
  ],
  "format": "number",
  "min": 0,
  "max": 100
}
~~~

## Interactive screening calculator

Edit the prevalence, sensitivity, or specificity below to see true positives, false positives and PPV update immediately.

~~~cells Screening
format: B=#,##0.00
Quantity,Value
Population screened,100000
Prevalence (%),1.0
Sensitivity (%),99.0
Specificity (%),95.0
True positives,=B2*(B3/100)*(B4/100)
False positives,=B2*(1-B3/100)*(1-B5/100)
Total positive tests,=B6+B7
Positive predictive value (%),=B6/B8*100
~~~

## Quick check-in

Use this form as a study check-in or workshop response. In SmallDocs Cloud or `sdoc feedback`, your answers save directly into the note for follow-up derivations.

~~~form
id: bayes-checkin
fields:
  - name: intuition
    type: radio
    label: Before reading the formula, what PPV would you have guessed at 1% prevalence?
    options: [Under 25%, Around 50%, Over 85%]
    required: true

  - name: next_topics
    type: checkbox
    label: Follow-up derivations to add next
    options: [Two independent sequential tests, Log-odds additive form, ROC vs precision-recall trade-off]
    default: [Two independent sequential tests]

  - name: questions
    type: textarea
    label: Questions or edge cases to explore
    rows: 3
    placeholder: "For example: what happens when two tests are not conditionally independent?"

buttons:
  - name: submit_checkin
    label: Submit check-in
    help: "Saves your responses inside this note."
~~~
