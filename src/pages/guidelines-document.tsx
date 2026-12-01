import common from "../../shared/i18n/en/common";
import { LegalDocument, Mail } from "./legal-document";

export default function GuidelinesDocument({ title = common.titleGuidelines }: { title?: string }) {
  return (
    <LegalDocument title={title} contentsLabel={common.policyContents}>
      <p>
        These Community Guidelines set out what is and is not permitted on Sonosphere. They form part of, and are
        enforced under, the <a href="/terms">Terms of Service</a>. They apply to everything you post or submit,
        including profiles, avatars, shouts, journal entries, playlists, tags, wiki entries, artwork, events, private
        messages, reports and Listening Data, and to conduct on and off the Service that affects Sonosphere or its
        users. They are not exhaustive. We may act against content or conduct that is not listed here but that, in our
        judgment, harms the Service or its users, and we apply them at our sole discretion.
      </p>

      <h2>1. Safety</h2>
      <ol>
        <li>
          <b>Minors.</b> No content that sexualizes, exploits or endangers anyone under 18, including drawn, generated
          or fictional depictions. We report apparent child sexual abuse material to the National Center for Missing &
          Exploited Children and to law enforcement, and permanently remove the accounts involved.
        </li>
        <li>
          <b>Violence and threats.</b> No threats of violence against any person or group, no incitement or
          glorification of violence, and no promotion of terrorist or violent extremist organizations or their
          propaganda.
        </li>
        <li>
          <b>Self-harm.</b> No content that encourages or instructs suicide, self-harm or disordered eating. Discussion
          of personal experience and recovery is permitted.
        </li>
        <li>
          <b>Dangerous activity.</b> No content that facilitates the sale of weapons, drugs or other regulated goods, or
          that provides instructions for serious harm.
        </li>
      </ol>

      <h2>2. Respect for Other Users</h2>
      <ol>
        <li>
          <b>Harassment.</b> No targeted abuse, insults, intimidation, pile-ons, repeated unwanted contact, or
          encouraging others to do any of these. Contacting someone again after they have blocked you, from any account,
          is harassment.
        </li>
        <li>
          <b>Hate.</b> No attacks, slurs, dehumanizing language or stereotypes directed at people on the basis of race,
          ethnicity, national origin, caste, religion, sex, gender, gender identity, sexual orientation, disability,
          serious illness or age, and no symbols or content promoting hate groups.
        </li>
        <li>
          <b>Privacy.</b> No posting of another person's private information, including real name, address, phone
          number, workplace, private messages or images, without their consent. No sharing of intimate images of any
          person without their consent.
        </li>
        <li>
          <b>Impersonation.</b> No pretending to be another person, artist, label or organization, or to be Sonosphere
          staff. Parody and fan accounts must say so clearly in their profile.
        </li>
        <li>
          <b>Disputes.</b> Criticism of music, artists and opinions is permitted. Criticism of a person's identity,
          appearance or private life is not.
        </li>
      </ol>

      <h2>3. Sexual and Graphic Content</h2>
      <ol>
        <li>
          No pornography or sexually explicit content anywhere on the Service, including avatars, images, artwork and
          links.
        </li>
        <li>
          Album artwork that contains nudity may be uploaded only where it is the official, unaltered release artwork,
          and we may restrict or replace it.
        </li>
        <li>No gratuitously violent, gory or shocking content.</li>
      </ol>

      <h2>4. Listening Data and Charts</h2>
      <ol>
        <li>
          Scrobbles must reflect music you actually listened to. Imports must come from your own listening history.
        </li>
        <li>
          No scripted, looped, muted, duplicated or fabricated plays, and no using multiple accounts, bots or
          coordinated groups to inflate any artist, album, track, tag or user in charts, statistics or recommendations.
        </li>
        <li>No offering, buying or selling plays, followers, listeners or chart positions.</li>
        <li>
          We may remove plays, reset statistics, exclude accounts from charts or remove accounts that we believe are
          manipulating data, without notice and without being required to show how we reached that conclusion.
        </li>
      </ol>

      <h2>5. Catalogue Contributions</h2>
      <ol>
        <li>
          <b>Wiki entries</b> must be factual, neutral and written in your own words. Do not copy biographies, reviews
          or press material from other sources. Do not vandalize, blank or insert promotional, defamatory or false
          content.
        </li>
        <li>
          <b>Artwork and images</b> must be the correct, official image for the artist, album or track, and you must
          have the right to upload them. No watermarks, unrelated images, memes or edited covers.
        </li>
        <li>
          <b>Tags</b> must describe the music. No tags used to insult, harass, spam or promote.
        </li>
        <li>
          <b>Events</b> must be real, publicly announced events with accurate dates, venues and line-ups. No fake
          events, ticket resale schemes or phishing links.
        </li>
        <li>
          <b>Corrections</b> must reflect how the release is officially credited. Do not merge or rename artists or
          releases to game charts or to settle disputes.
        </li>
      </ol>

      <h2>6. Spam, Scams and Platform Abuse</h2>
      <ol>
        <li>
          No unsolicited advertising, repetitive or off-topic posting, mass messaging, follow-for-follow schemes or link
          spam.
        </li>
        <li>
          Artists, labels and promoters may share their own music where relevant, but may not spam shouts, messages or
          tags with it.
        </li>
        <li>
          No phishing, malware, scams, giveaways that collect personal information, or links that disguise their
          destination.
        </li>
        <li>
          No creating multiple accounts to evade blocks, restrictions or bans, to vote or post repeatedly, or to
          impersonate support.
        </li>
        <li>
          No automated access, scraping or bulk collection outside the documented <a href="/developers">API</a>.
        </li>
      </ol>

      <h2>7. Intellectual Property</h2>
      <p>
        Post only content you created or have the right to share. No links to unauthorized copies of music, albums,
        videos or software. Rights holders may report infringement under Section 15 of the{" "}
        <a href="/terms">Terms of Service</a>. Accounts that repeatedly infringe will be terminated.
      </p>

      <h2>8. Illegal Content</h2>
      <p>
        No content or conduct that is unlawful in the United States or that facilitates unlawful activity, including
        fraud, defamation, unlawful gambling and the sale of illegal goods or services.
      </p>

      <h2>9. Reporting</h2>
      <ol>
        <li>
          Use the report option on the content or profile concerned. Reports are confidential, and we do not tell the
          reported user who reported them, except as required by law.
        </li>
        <li>
          You can block any user. Blocking prevents them from messaging you or posting on your profile. You can also
          limit who may message you, or turn off shouts on your profile, in your settings.
        </li>
        <li>Reporting a private message gives us permission to review that conversation.</li>
        <li>
          False, bad-faith or retaliatory reports, and mass reporting, are themselves a violation of these Guidelines.
        </li>
        <li>
          If someone is in immediate danger, contact local emergency services. Sonosphere is not an emergency service.
        </li>
      </ol>

      <h2>10. Enforcement</h2>
      <ol>
        <li>
          Depending on severity and history, we may remove content, issue a warning, restrict features (such as posting,
          messaging, uploading or editing), remove or exclude Listening Data, suspend an account temporarily, or
          terminate it permanently. Severe violations, including any involving minors, credible threats or doxxing,
          result in immediate termination without warning.
        </li>
        <li>Enforcement may apply to all accounts we believe are operated by the same person.</li>
        <li>
          We are not required to explain any decision, to warn before acting, or to apply any particular sequence of
          penalties. We are not obliged to review every report or to act on any of them.
        </li>
        <li>
          You may ask us to reconsider a decision by emailing <Mail /> from the address on your account within 30 days.
          We may decline to review any decision, and our decision on review is final.
        </li>
        <li>
          We may preserve content and account information related to violations and disclose it to law enforcement as
          described in the <a href="/privacy">Privacy Policy</a>.
        </li>
      </ol>

      <h2>11. Changes</h2>
      <p>
        We may update these Guidelines at any time by posting a revised version. Updated Guidelines apply from the date
        they are posted, including to content already on the Service.
      </p>
    </LegalDocument>
  );
}
