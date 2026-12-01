import { Link } from "react-router-dom";
import { t } from "../i18n";
import { Legal, D, Mail } from "./legal";

export default function Privacy() {
  return (
    <Legal title={t("common.titlePrivacy")}>
      <p>
        This Privacy Policy (this "Policy") describes how the operator of Sonosphere, together with its successors and
        assigns ("Sonosphere," "we," "us" or "our"), collects, uses, discloses, retains and otherwise processes Personal
        Information in connection with the Service. This Policy is incorporated into and forms part of our{" "}
        <Link to="/terms">Terms of Service</Link> (the "Terms"). Capitalized terms used but not defined in this Policy
        have the meanings given in the Terms. BY ACCESSING OR USING THE SERVICE, YOU ACKNOWLEDGE THAT YOU HAVE READ AND
        UNDERSTOOD THIS POLICY AND, TO THE EXTENT PERMITTED OR REQUIRED BY APPLICABLE LAW, CONSENT TO THE COLLECTION,
        USE, DISCLOSURE AND OTHER PROCESSING OF YOUR INFORMATION AS DESCRIBED HEREIN. IF YOU DO NOT AGREE WITH THIS
        POLICY, YOU MUST NOT ACCESS OR USE THE SERVICE.
      </p>

      <h2 id="scope-and-definitions">1. Scope and Definitions</h2>
      <p>
        1.1 This Policy applies to information processed by Sonosphere through the Service. This Policy does not apply
        to (a) information processed by any Third-Party Service or Application, even if accessed through the Service;
        (b) information you disclose publicly or to other users; or (c) aggregated, de-identified or anonymized
        information, which is not Personal Information.
      </p>
      <p>
        1.2 In this Policy: <D>Personal Information</D> means information that identifies, relates to, describes, is
        reasonably capable of being associated with, or could reasonably be linked, directly or indirectly, with a
        particular natural person or household, and includes "personal data" and "personal information" as defined under
        applicable Privacy Laws; <D>Privacy Laws</D> means all laws and regulations applicable to Sonosphere's
        processing of Personal Information, including, to the extent applicable, the California Consumer Privacy Act of
        2018, as amended by the California Privacy Rights Act of 2020, and its implementing regulations (the "CCPA"),
        the California Online Privacy Protection Act ("CalOPPA"), other U.S. state privacy laws, the Children's Online
        Privacy Protection Act ("COPPA"), and the EU and UK General Data Protection Regulations ("GDPR"); and{" "}
        <D>process</D> means any operation performed on information, including collection, recording, organization,
        storage, adaptation, retrieval, use, disclosure, combination, restriction, erasure and destruction.
      </p>
      <p>
        1.3 For purposes of the CCPA and similar laws, Sonosphere is a "business" or "controller" with respect to
        Personal Information it processes for its own purposes through the Service, to the extent such laws apply to
        Sonosphere. Nothing in this Policy shall be construed as an admission that any particular Privacy Law applies to
        Sonosphere.
      </p>

      <h2 id="information-we-collect">2. Information We Collect</h2>
      <p>
        2.1 <i>Information you provide to us.</i> We collect the following categories of information that you provide
        directly:
      </p>
      <ol>
        <li>
          <b>Account information:</b> username, email address, password (which we store only in salted, hashed form),
          and records of email verification and password resets;
        </li>
        <li>
          <b>Profile information:</b> real name, country, website, biography, avatar, and account, privacy, notification
          and display preferences;
        </li>
        <li>
          <b>Listening Data:</b> scrobbles (including track, artist and album names, timestamps and the Application
          used), now-playing status, loved tracks, and listening history you import from files or other services;
        </li>
        <li>
          <b>User Content:</b> tags, wiki contributions, images and artwork, comments and shouts, journal entries,
          playlists, events and attendance, obsessions, follows, blocks, reports and other content you submit;
        </li>
        <li>
          <b>Private messages:</b> the content and metadata (including sender, recipient and timestamps) of private
          messages you send and receive;
        </li>
        <li>
          <b>Developer information:</b> if you register for API access, the name, description and callback URL of your
          Application and records of its use of the API; and
        </li>
        <li>
          <b>Correspondence:</b> the content of any communication you send to us, including support requests, reports,
          DMCA notices, privacy requests and Feedback, together with your contact information.
        </li>
      </ol>
      <p>
        2.2 <i>Information from Third-Party Services and Applications.</i>
      </p>
      <ol>
        <li>
          <b>Spotify:</b> if you connect a Spotify account, we receive OAuth access and refresh tokens, the permission
          scopes you granted, your Spotify account identifier, and your recently played tracks and associated metadata,
          which we process into Listening Data. If you enable playback, your browser communicates directly with Spotify
          using a short-lived access token we issue to it, and Spotify may collect information subject to its own
          privacy policy;
        </li>
        <li>
          <b>Discord:</b> if you link a Discord account, we receive your Discord account identifier and username. If you
          also turn on logging plays from your Discord status, our bot receives the activity status that Discord shares
          with members of the Sonosphere Discord server while you are a member. We use only the music you are shown
          listening to, which we process into Listening Data, and we do not store the status itself. We disregard the
          status of members who have not turned this on;
        </li>
        <li>
          <b>Applications:</b> Applications you authorize transmit to us Listening Data, now-playing information and any
          other data submitted through the API on your behalf, together with identifiers of the Application; and
        </li>
        <li>
          <b>Other sources:</b> we may obtain music metadata, artist information, images and corrections from public
          databases and other third-party sources. Such information generally does not relate to you, but may be
          combined with information associated with your Account.
        </li>
      </ol>
      <p>
        2.3 <i>Information collected automatically.</i> When you access or use the Service, we and our service providers
        automatically collect certain information, including:
      </p>
      <ol>
        <li>
          <b>Device and connection information:</b> IP address, approximate location derived from IP address, browser
          type and version, operating system, device type, language preferences, referring and exit URLs, and request
          headers;
        </li>
        <li>
          <b>Usage information:</b> pages and features accessed, actions taken, search queries, dates and times of
          access, and interactions with the web player;
        </li>
        <li>
          <b>Log and security information:</b> server logs, error reports, rate-limiting records, authentication events,
          and records of moderation and administrative actions; and
        </li>
        <li>
          <b>Cookies and similar technologies:</b> information collected as described in Section 4.
        </li>
      </ol>
      <p>
        2.4 <i>Inferences.</i> We derive inferences from the information described above, including your musical
        preferences, similar artists, recommendations, compatibility with other users ("neighbours"), and listening
        reports and statistics.
      </p>
      <p>
        2.5 <i>Information you choose not to provide.</i> You are not legally required to provide any Personal
        Information to us. However, certain information is necessary to create an Account or use certain features, and
        if you decline to provide it, you may be unable to use the Service or such features.
      </p>

      <h2 id="how-we-use-information">3. How We Use Information</h2>
      <p>3.1 We use the information we collect for the following purposes:</p>
      <ol>
        <li>
          <b>To provide the Service:</b> creating and administering your Account; authenticating you; recording,
          importing and displaying Listening Data; operating profiles, libraries, charts, playlists, events, messaging,
          the web player and all other features; and processing API requests;
        </li>
        <li>
          <b>To personalize the Service:</b> generating recommendations, similar artists, neighbours, listening reports,
          radio stations and other personalized content;
        </li>
        <li>
          <b>To generate Derived Data:</b> compiling site-wide charts, statistics, rankings, catalogue data, metadata
          corrections and similarity data, which may be published or otherwise exploited as described in the Terms;
        </li>
        <li>
          <b>To communicate with you:</b> sending verification, password reset, security and other transactional
          messages; sending notifications and digests in accordance with your preferences; responding to your requests
          and inquiries; and notifying you of changes to the Service, the Terms or this Policy;
        </li>
        <li>
          <b>For safety, security and integrity:</b> detecting, investigating, preventing and responding to spam, fraud,
          abuse, automated access, chart manipulation, security incidents, intellectual property infringement and other
          harmful, unauthorized or illegal activity; verifying accounts; enforcing rate limits; and protecting the
          rights, property and safety of Sonosphere, our users and others;
        </li>
        <li>
          <b>For moderation and enforcement:</b> reviewing reported content and conduct; enforcing the Terms and our
          other policies; and maintaining records of enforcement actions;
        </li>
        <li>
          <b>For analytics and improvement:</b> understanding how the Service is used, including through aggregate
          traffic and performance reports from Cloudflare Web Analytics; diagnosing and fixing technical problems; and
          researching, developing, testing and improving the Service and new products, services and features;
        </li>
        <li>
          <b>For legal and compliance purposes:</b> complying with applicable law, regulation, legal process and
          governmental requests; establishing, exercising and defending legal claims; and responding to DMCA notices and
          privacy requests;
        </li>
        <li>
          <b>For business transactions:</b> in connection with any actual or contemplated merger, acquisition,
          financing, reorganization, bankruptcy or sale of assets, as described in Section 6.1(h); and
        </li>
        <li>
          <b>For other purposes:</b> any other purpose disclosed to you at the time of collection, or with your consent.
        </li>
      </ol>
      <p>
        3.2 <i>De-identified and aggregated information.</i> We may de-identify, pseudonymize or aggregate information
        so that it no longer reasonably identifies you, and may use, publish, disclose and otherwise exploit such
        information for any lawful purpose without restriction or notice to you. Where we maintain de-identified
        information, we will take reasonable measures to ensure it cannot be associated with a natural person, publicly
        commit to maintain and use it in de-identified form, and not attempt to re-identify it except as permitted by
        law.
      </p>
      <p>
        3.3 <i>Automated processing.</i> Recommendations, charts, similarity scores, spam detection and certain
        moderation tools rely on automated processing. We do not engage in automated decision-making that produces legal
        effects concerning you or similarly significantly affects you, within the meaning of applicable Privacy Laws.
      </p>
      <p>
        3.4 <i>Legal bases (EEA and UK users).</i> To the extent the GDPR applies, we process Personal Information on
        the following legal bases: (a) performance of our contract with you (the Terms), including to provide the
        Service; (b) our legitimate interests, including operating, securing, improving and promoting the Service,
        generating Derived Data, preventing fraud and abuse, enforcing our Terms and establishing or defending legal
        claims, where such interests are not overridden by your interests or fundamental rights; (c) compliance with
        legal obligations; and (d) your consent, where we request it, which you may withdraw at any time without
        affecting the lawfulness of processing prior to withdrawal.
      </p>

      <h2 id="cookies-and-local-storage">4. Cookies, Local Storage and Similar Technologies</h2>
      <p>4.1 We use the following technologies:</p>
      <ol>
        <li>
          <b>Strictly necessary cookies:</b> a session cookie that keeps you signed in and protects your Account. The
          Service cannot function without this cookie when you are signed in;
        </li>
        <li>
          <b>Local storage:</b> your browser's local storage, which we use to remember your player queue and position,
          display preferences and similar settings on your device. This information remains on your device unless
          transmitted as part of a request to the Service;
        </li>
        <li>
          <b>Security technologies:</b> Cloudflare, Inc. provides content delivery and security services and may set
          cookies or collect device, browser and network signals (including through Cloudflare Turnstile) to distinguish
          humans from automated traffic and protect the Service from attacks;
        </li>
        <li>
          <b>Analytics:</b> we use Cloudflare Web Analytics, provided by Cloudflare, Inc., to measure aggregate traffic
          and performance. When you load a page, Cloudflare may record the page visited, referring URL, browser,
          operating system, device type, approximate country derived from your IP address, and page load timing.
          Cloudflare Web Analytics does not use cookies or local storage to identify you, does not fingerprint your
          device, and does not track you across websites; we receive only aggregated reports; and
        </li>
        <li>
          <b>Embedded content:</b> when you play content through the web player, embedded players provided by YouTube
          (Google LLC) or Spotify may set cookies and collect information subject to their own policies. When a track
          page shows lyrics, your browser requests them directly from the third-party lyrics providers used by the
          open-source am-lyrics component, which receive the track's title, artist, album and duration together with
          your IP address and browser information, subject to their own policies.
        </li>
      </ol>
      <p>
        4.2 We do not use third-party advertising or cross-site tracking cookies. You may configure your browser to
        block or delete cookies and local storage, but doing so may prevent you from signing in or using certain
        features.
      </p>
      <p>
        4.3 <i>Do Not Track.</i> Pursuant to California Business and Professions Code Section 22575(b), we disclose that
        the Service does not currently respond to "Do Not Track" signals or similar mechanisms, because no uniform
        technological standard for recognizing and implementing such signals has been adopted. We do not track users
        over time and across third-party websites to provide targeted advertising, and we do not knowingly permit third
        parties to do so through the Service, other than as may occur through embedded content described in Section
        4.1(e).
      </p>
      <p>
        4.4 <i>Global Privacy Control.</i> Because we do not sell or share Personal Information as those terms are
        defined under the CCPA, opt-out preference signals such as Global Privacy Control do not change our processing.
        If our practices change, we will process such signals as required by applicable law.
      </p>

      <h2 id="public-information">5. Public Information</h2>
      <p>
        5.1 The Service is a social platform, and much of the information associated with your Account is public by
        design. Except to the extent limited by your privacy settings, the following is publicly available to any
        person, including persons who are not registered users, and may be indexed by search engines and retrieved by
        third parties through the API: your username, avatar, profile information, registration date, listening history,
        play counts, top artists, albums and tracks, loved tracks, listening reports, playlists, tags, comments and
        shouts, journal entries, events and attendance, follows and followers, obsessions, neighbours and catalogue
        contributions.
      </p>
      <p>
        5.2 You may restrict the visibility of your recent and historical listening activity in your{" "}
        <Link to="/settings/privacy">privacy settings</Link>. Restricting visibility does not prevent the use of your
        Listening Data to generate Derived Data, including aggregate charts, or affect information that was public or
        copied by third parties before the restriction took effect.
      </p>
      <p>
        5.3 Information you make public may be viewed, collected, copied, retained, used and redistributed by others,
        including in Applications, archives, search engine caches and datasets outside our control, and may persist
        after you delete it or your Account. Sonosphere has no obligation and no ability to remove information from
        third-party services and is not responsible for any use of public information by any third party. Please
        exercise discretion in deciding what to make public.
      </p>
      <p>5.4 Your email address, password, private messages and IP address are not displayed publicly.</p>

      <h2 id="disclosure-of-information">6. Disclosure of Information</h2>
      <p>
        6.1 We may disclose information to the following categories of recipients and in the following circumstances:
      </p>
      <ol>
        <li>
          <b>Service providers:</b> to vendors, contractors and service providers that perform services on our behalf,
          including hosting, cloud computing and data storage providers (which may include Cloudflare, Inc., Amazon Web
          Services, Inc., Google LLC and Microsoft Corporation), content delivery, security and analytics providers
          (such as Cloudflare, Inc.), email delivery providers, error monitoring and diagnostics providers (which may
          include Functional Software, Inc., doing business as Sentry), and providers of software and technical support,
          subject to obligations to process such information only to provide services to us;
        </li>
        <li>
          <b>Third-Party Services you connect:</b> to Spotify and any other Third-Party Service you connect, to the
          extent necessary to provide the connected feature, including transmission of access tokens, search queries and
          playback commands;
        </li>
        <li>
          <b>Applications you authorize:</b> to any Application you authorize, which may access and submit information
          associated with your Account as permitted by the Service;
        </li>
        <li>
          <b>Embedded content providers:</b> to YouTube (Google LLC) and other providers of embedded content when you
          use the web player, and to third-party lyrics providers when you view a track page, which receive information
          from your browser directly;
        </li>
        <li>
          <b>Other users and the public:</b> as described in Section 5, and to the participants in any conversation you
          join;
        </li>
        <li>
          <b>Legal process and law enforcement:</b> to courts, regulators, law enforcement agencies, government
          authorities and other third parties where we believe in good faith that disclosure is required or permitted by
          applicable law, regulation, subpoena, warrant, court order or other legal process, or is necessary to respond
          to a lawful request by public authorities, including to meet national security or law enforcement
          requirements;
        </li>
        <li>
          <b>Protection of rights and safety:</b> where we believe in good faith that disclosure is necessary or
          appropriate to enforce or apply the Terms or other agreements; to investigate or prevent actual or suspected
          fraud, abuse, infringement, security incidents or other illegal or harmful activity; to protect the rights,
          property or safety of Sonosphere, our users, the public or others; or in an emergency involving potential
          threats to the physical safety of any person;
        </li>
        <li>
          <b>Business transfers:</b> to any actual or prospective acquirer, successor, assignee, investor, lender or
          other party, and their advisors, in connection with, or during the negotiation or due diligence of, any
          merger, acquisition, consolidation, financing, reorganization, restructuring, joint venture, bankruptcy,
          insolvency, receivership, sale of assets or transfer of all or any portion of the Service, in which case
          Personal Information may be among the assets transferred and may be used by the recipient subject to this
          Policy or a policy no less protective;
        </li>
        <li>
          <b>Professional advisors:</b> to our lawyers, accountants, auditors and insurers, in the course of the
          professional services they render to us;
        </li>
        <li>
          <b>Affiliates:</b> to any current or future parent, subsidiary or affiliate of Sonosphere, which shall be
          bound by this Policy; and
        </li>
        <li>
          <b>With your consent or at your direction:</b> to any other person with your consent or at your direction.
        </li>
      </ol>
      <p>
        6.2 <i>No sale or sharing.</i> We do not sell Personal Information, and we do not share Personal Information for
        cross-context behavioral advertising, as the terms "sell" and "share" are defined under the CCPA. We have not
        done so in the preceding twelve (12) months. We do not sell Personal Information as defined under Nevada Revised
        Statutes Chapter 603A.
      </p>
      <p>
        6.3 <i>Law enforcement requests.</i> Sonosphere may, but is not obligated to, notify affected users of requests
        for their information, and will not do so where prohibited by law, where notice would be futile or
        counterproductive, or where we believe notice could create a risk of harm to any person.
      </p>

      <h2 id="access-to-private-messages-and-account-information">
        7. Access to Private Messages and Account Information
      </h2>
      <p>
        7.1 Private messages are stored on our systems and are not end-to-end encrypted. Authorized personnel of
        Sonosphere may access, review, retain and disclose private messages and other non-public Account information (a)
        when a message or conversation is reported by a participant; (b) when we reasonably suspect spam, fraud,
        harassment, abuse or other violation of the Terms; (c) to protect the safety of any person; (d) as necessary to
        maintain, troubleshoot, secure and improve the Service; and (e) as required or permitted by law or legal
        process, including as described in Section 6.1(f) and (g).
      </p>
      <p>
        7.2 Where permitted by law, we may preserve information associated with an Account, including after the Account
        is deleted, in response to legal process, a preservation request, or where we reasonably believe preservation is
        necessary to investigate or prevent harm or violations of the Terms.
      </p>

      <h2 id="retention">8. Retention</h2>
      <p>
        8.1 We retain Personal Information for as long as reasonably necessary to fulfill the purposes for which it was
        collected, as described in this Policy, including for as long as your Account is active, and thereafter for as
        long as necessary to comply with legal obligations, resolve disputes, prevent fraud and abuse, enforce our
        agreements, maintain the security and integrity of the Service, and establish, exercise or defend legal claims.
        In determining retention periods, we consider the amount, nature and sensitivity of the information, the
        potential risk of harm from unauthorized use or disclosure, the purposes of processing and whether those
        purposes can be achieved by other means, and applicable legal requirements.
      </p>
      <p>
        8.2 Without limiting Section 8.1: (a) Account, profile, Listening Data and User Content are retained until you
        delete them or your Account; (b) private messages are retained until your Account is deleted, provided that
        copies held by the other participants in a conversation remain available to them; (c) rate-limiting and similar
        security records are generally retained for limited periods of hours to days; (d) server and security logs are
        retained for a limited period consistent with operational and security needs; (e) Spotify tokens are retained
        until you disconnect Spotify or delete your Account; and (f) records of moderation, enforcement and
        administrative actions, reports and audit logs may be retained for as long as necessary for safety, integrity
        and legal purposes, including after Account deletion.
      </p>
      <p>
        8.3 When you delete your Account, we delete or de-identify Personal Information associated with it, including
        sessions, Listening Data, posts, playlists, private messages and profile information, within a reasonable
        period, except that: (a) residual copies may remain in backup and archival systems until they are overwritten or
        deleted in the ordinary course; (b) Catalogue Contributions, including wiki revisions, images, artwork and
        events, may be retained and attributed to "a deleted user"; (c) Derived Data and aggregated or de-identified
        information may be retained indefinitely; (d) information may be retained as described in Sections 7.2 and
        8.2(f); and (e) information may be retained as required or permitted by applicable law.
      </p>

      <h2 id="your-choices">9. Your Choices</h2>
      <p>
        Subject to applicable law and the limitations described in this Policy, you may: (a) review and update your
        profile information and settings at any time through your Account settings; (b) restrict the visibility of your
        listening activity through your <Link to="/settings/privacy">privacy settings</Link>; (c) export your Listening
        Data and loved tracks in machine-readable formats from <Link to="/settings/data">Your data</Link>; (d) delete
        individual scrobbles, User Content or your entire Account through your Account settings; (e) disconnect Spotify
        and revoke the access of Applications through your Account settings; (f) block other users; and (g) opt out of
        optional email communications through your notification settings or the instructions in such emails, provided
        that we may continue to send transactional, security, legal and administrative communications, which you may not
        opt out of while you maintain an Account.
      </p>

      <h2 id="privacy-rights">10. Privacy Rights</h2>
      <p>
        10.1 <i>Your rights.</i> Depending on your jurisdiction of residence and subject to applicable exceptions, you
        may have some or all of the following rights with respect to your Personal Information: (a) to confirm whether
        we process your Personal Information and to access it; (b) to know the categories and specific pieces of
        Personal Information we have collected, the categories of sources, the business or commercial purposes for
        collection, and the categories of third parties to whom we disclose it; (c) to correct inaccurate Personal
        Information; (d) to delete Personal Information; (e) to obtain a portable copy of Personal Information; (f) to
        opt out of the sale or sharing of Personal Information, targeted advertising, or profiling in furtherance of
        decisions producing legal or similarly significant effects (although we do not engage in such activities); (g)
        to restrict or object to certain processing; (h) to withdraw consent, where processing is based on consent; and
        (i) not to receive discriminatory treatment for exercising any of these rights.
      </p>
      <p>
        10.2 <i>Submitting requests.</i> To exercise any of these rights, email <Mail /> from the email address
        associated with your Account with the subject line "Privacy Request," specifying the right you wish to exercise.
        Many requests can also be fulfilled directly through the self-service tools described in Section 9.
      </p>
      <p>
        10.3 <i>Verification.</i> We will take reasonable steps to verify your identity before fulfilling any request,
        which may include requiring you to make the request from the email address associated with your Account, to sign
        in to your Account, or to provide additional information. The degree of verification required may depend on the
        sensitivity of the information and the nature of the request. We will use information provided for verification
        only for that purpose. We cannot fulfill a request if we cannot verify your identity or authority to make it.
      </p>
      <p>
        10.4 <i>Authorized agents.</i> You may designate an authorized agent to submit a request on your behalf. We may
        require the agent to provide written permission signed by you or a valid power of attorney, and may require you
        to verify your identity directly with us and confirm that you provided the agent permission to submit the
        request.
      </p>
      <p>
        10.5 <i>Response.</i> We will respond to verifiable requests within the time required by applicable law, which
        we may extend where permitted. We are not required to respond to more than two requests to know or access from
        the same individual in a twelve-month period, or to requests that are manifestly unfounded, excessive or
        repetitive, for which we may charge a reasonable fee or decline to act, where permitted by law. We may deny a
        request, in whole or in part, where permitted by applicable law, including where fulfilling the request would
        (a) infringe the rights or freedoms of others; (b) require us to disclose trade secrets or re-identify
        de-identified data; (c) interfere with legal obligations, the establishment, exercise or defense of legal
        claims, or the detection or prevention of security incidents, fraud or illegal activity; or (d) be impossible or
        involve disproportionate effort. If we deny a request, we will explain the reasons where required.
      </p>
      <p>
        10.6 <i>Appeals.</i> If you reside in a jurisdiction that provides a right to appeal and we decline to take
        action on your request, you may appeal our decision by emailing <Mail /> with the subject line "Privacy Request
        Appeal" within a reasonable period after our decision. We will respond to your appeal within the time required
        by applicable law. If your appeal is denied, you may contact the attorney general or data protection authority
        of your jurisdiction.
      </p>
      <p>
        10.7 <i>EEA and UK users.</i> If the GDPR applies to our processing of your Personal Information, you have the
        right to lodge a complaint with the supervisory authority in your country of residence, place of work or place
        of the alleged infringement, although we encourage you to contact us first so that we may attempt to resolve
        your concern.
      </p>

      <h2 id="notice-to-california-residents">11. Notice to California Residents</h2>
      <p>
        11.1 This Section supplements this Policy and applies solely to California residents, to the extent the CCPA
        applies to Sonosphere. In the preceding twelve (12) months, we have collected the following categories of
        Personal Information enumerated in the CCPA, from the sources described in Section 2, for the business and
        commercial purposes described in Section 3, and have disclosed each such category for a business purpose to the
        categories of recipients described in Section 6.1(a) through (k):
      </p>
      <ol>
        <li>
          <b>Identifiers:</b> such as username, email address, IP address, Account identifiers and Spotify account
          identifier;
        </li>
        <li>
          <b>Personal information categories listed in Cal. Civ. Code § 1798.80(e):</b> such as name, where provided;
        </li>
        <li>
          <b>Internet or other electronic network activity information:</b> such as browsing and usage information,
          interactions with the Service, and log data;
        </li>
        <li>
          <b>Geolocation data:</b> limited to approximate location derived from IP address, and any country you provide;
        </li>
        <li>
          <b>Audio, electronic, visual or similar information:</b> such as Listening Data and images you upload;
        </li>
        <li>
          <b>Inferences:</b> drawn from the foregoing to create a profile reflecting your musical preferences and
          characteristics, such as recommendations and compatibility scores; and
        </li>
        <li>
          <b>Sensitive personal information:</b> limited to Account log-in credentials (username or email address in
          combination with a password) and the contents of private messages, which we collect and use only for purposes
          permitted under Cal. Code Regs. tit. 11, § 7027(m), and not for the purpose of inferring characteristics about
          you.
        </li>
      </ol>
      <p>
        11.2 We do not sell or share Personal Information, and we have no actual knowledge of selling or sharing the
        Personal Information of consumers under sixteen (16) years of age. We do not use or disclose sensitive personal
        information for purposes that would give rise to a right to limit under the CCPA. Retention periods for each
        category are described in Section 8.
      </p>
      <p>
        11.3 <i>Shine the Light.</i> Under California Civil Code Section 1798.83, California residents may request
        certain information regarding our disclosure of Personal Information to third parties for their direct marketing
        purposes. We do not disclose Personal Information to third parties for their direct marketing purposes.
      </p>
      <p>
        11.4 <i>Minors.</i> Pursuant to California Business and Professions Code Section 22581, California residents
        under the age of eighteen (18) who are registered users may request removal of content they have publicly posted
        on the Service by deleting it through the Service or by emailing <Mail />. Removal does not ensure complete or
        comprehensive removal of the content or information, including where it has been copied or reposted by third
        parties, and we are not required to remove content in the circumstances described in Section 22581(b).
      </p>

      <h2 id="security">12. Security</h2>
      <p>
        12.1 We implement administrative, technical and physical safeguards that we consider reasonable and appropriate
        to protect Personal Information against unauthorized access, use, alteration and disclosure, including
        encryption of data in transit, hashing of passwords, access controls and network protections. However, no method
        of transmission over the internet, method of electronic storage or security measure is completely secure, and we
        cannot and do not guarantee the absolute security of any information.
      </p>
      <p>
        12.2 YOU ACKNOWLEDGE THAT YOU PROVIDE INFORMATION TO US AT YOUR OWN RISK. TO THE FULLEST EXTENT PERMITTED BY
        APPLICABLE LAW, SONOSPHERE SHALL NOT BE LIABLE FOR ANY UNAUTHORIZED ACCESS TO, OR USE, ALTERATION, DISCLOSURE,
        LOSS OR DESTRUCTION OF, ANY INFORMATION, EXCEPT TO THE EXTENT CAUSED BY OUR FAILURE TO IMPLEMENT AND MAINTAIN
        REASONABLE SECURITY PROCEDURES AND PRACTICES AS REQUIRED BY APPLICABLE LAW, AND IN ALL CASES SUBJECT TO THE
        LIMITATIONS OF LIABILITY IN THE TERMS.
      </p>
      <p>
        12.3 You are responsible for maintaining the confidentiality of your password and for restricting access to your
        devices. In the event of a security breach affecting your Personal Information, we will notify you and
        applicable authorities where and as required by applicable law, which notice may be provided by email or by
        posting on the Service.
      </p>

      <h2 id="children">13. Children</h2>
      <p>
        The Service is not directed to children under the age of thirteen (13), and we do not knowingly collect, use or
        disclose Personal Information from children under 13. If you are under 13, you may not use the Service or
        provide any information to us. If we learn that we have collected Personal Information from a child under 13
        without verifiable parental consent, we will take steps to delete such information and terminate the associated
        Account as promptly as practicable. If you believe that we may have collected information from a child under 13,
        please contact us at <Mail />. Users between the ages of 13 and the age of majority in their jurisdiction may
        use the Service only with the involvement and consent of a parent or legal guardian, as provided in the Terms.
      </p>

      <h2 id="international-data-transfers">14. International Data Transfers</h2>
      <p>
        Sonosphere is based in, and the Service is operated from, the United States. The servers that store your Account
        and Listening Data are located in the State of California. Our service providers, which may include Cloudflare,
        Amazon Web Services, Google and Microsoft, may store and process information in the United States and other
        countries. If you access the Service from outside the United States, you acknowledge and agree that your
        information will be transferred to, stored in and processed in the United States and such other countries, which
        may have data protection laws that differ from, and may be less protective than, those of your jurisdiction, and
        where government authorities may be able to access your information. To the extent required by applicable
        Privacy Laws, we rely on appropriate safeguards or applicable derogations for such transfers, including the
        necessity of the transfer for the performance of our contract with you.
      </p>

      <h2 id="third-party-services-and-applications">15. Third-Party Services and Applications</h2>
      <p>
        The Service contains links to, embeds content from, and integrates with Third-Party Services and Applications
        that are not owned or controlled by Sonosphere. This Policy does not apply to, and Sonosphere is not responsible
        for, the privacy, security or data practices of any Third-Party Service or Application, including any
        information you provide to them or that they collect from you directly. Your use of Third-Party Services and
        Applications is governed by their respective privacy policies and terms, which we encourage you to review. Our
        inclusion of a link or integration does not imply our endorsement of the Third-Party Service or Application or
        of its practices.
      </p>

      <h2 id="changes-to-this-policy">16. Changes to this Policy</h2>
      <p>
        We may amend this Policy at any time in our sole discretion. Amendments are effective upon posting to the
        Service unless otherwise stated, and the "last updated" date above will be revised accordingly. Where required
        by applicable law, we will provide additional notice of material changes or obtain your consent. Otherwise, we
        may, but are not obligated to, provide notice by email, banner or other means. Your continued access to or use
        of the Service after any amendment constitutes your acceptance of the amended Policy. If you do not agree to any
        amendment, you must cease using the Service and delete your Account. This Policy is governed by Sections 23 and
        24 of the Terms.
      </p>

      <h2 id="contact">17. Contact</h2>
      <p>
        Questions, comments, complaints and requests regarding this Policy or our privacy practices may be directed to
        the operator of Sonosphere at <Mail />.
      </p>
    </Legal>
  );
}
