export interface OperationStoryCharacter {
  id: string;
  name: string;
  position: string;
  department: string;
  personality: string[];
  background: string;
  storyRole: string;
  knownInfo: string;
  withheldInfo: string;
  dialogueAppearances: string[];
  relatedEvidence: string[];
  participantVisible: boolean;
  isSpoilerHidden?: boolean;
  relevantCases: number[];
}

export interface DialogueLine {
  speakerId: string;
  speakerName: string;
  role: string;
  line: string;
  evidenceRef?: string;
}

export interface MasterTimelineRecord {
  eventId: string;
  title: string;
  displayedTimestamp: string;
  timezone: string;
  utcTimestamp: string;
  sourceSystem: string;
  description: string;
  evidenceAssociations: string[];
  relatedCharacters: string[];
  participantKnown: string;
  establishes: string;
  authentic: boolean;
  relevant: boolean;
  intentionalContradictions: string;
}

export interface Case1JudgeRubricData {
  maxPoints: number;
  expectedObservations: string[];
  minimumReasoning: string;
  strongReasoning: string;
  excellentReasoning: string;
  commonMistakes: string[];
  fullCreditExample: string;
  partialCreditExample: string;
  zeroCreditExample: string;
}

export interface OperationFalseHorizonDocument {
  story: {
    investigationTitle: string;
    classification: string;
    sectorLabel: string;
    openingTransmission: {
      title: string;
      classificationBadge: string;
      lines: string[];
      incidentSummary: string;
      missionObjective: string;
    };
    briefing: {
      situation: string;
      knownFacts: string[];
      unresolvedQuestions: string[];
      missionObjective: string;
      operationalInstructions: string[];
    };
    caseIntroductions: Record<'1' | '2' | '3' | '4', {
      chapterLabel: string;
      subtitle: string;
      narrativeIntro: string;
      objectivePrompt: string;
    }>;
    narrativeTransitions: Record<'afterCase1' | 'afterCase2' | 'afterCase3' | 'afterCase4', string>;
    case4AuxiliaryLog: {
      code: string;
      title: string;
      sourceSystem: string;
      timestampUtc: string;
      content: string;
    };
    closingTransmission: {
      speaker: string;
      speakerTitle: string;
      title: string;
      lines: string[];
      nextPhaseHook: string;
    };
  };
  characters: OperationStoryCharacter[];
  dialogues: Record<'briefing' | 'case1' | 'case2' | 'case3' | 'case4', DialogueLine[]>;
  masterTimeline: MasterTimelineRecord[];
  case1JudgeRubric: Case1JudgeRubricData;
  privateAnswerKeyMeta: Record<string, {
    title: string;
    correctAnswer: string;
    reasoning: string;
    evidenceReferences: string[];
    relevantTimestamps: string;
    distractorNotes: string;
    scoringMethod: string;
    commonMistakes: string;
  }>;
}

export const DEFAULT_OPERATION_FALSE_HORIZON_DOC: OperationFalseHorizonDocument = {
  story: {
    investigationTitle: 'OPERATION FALSE HORIZON',
    classification: 'AIB — LEVEL 07 / EYES ONLY',
    sectorLabel: 'SECTOR 4 // THE CITADEL INFRASTRUCTURE',
    openingTransmission: {
      title: 'CHAPTER 0 — THE ALERT',
      classificationBadge: 'AIB PRIORITY OVERRIDE // EYES ONLY',
      lines: [
        'At 14:15 UTC, Sector 4 orbital telemetry went dark for twenty-two minutes.',
        'The external contractor report blamed a catastrophic meteorite impact.',
        'The Citadel’s primary hull sensor recorded a fraction of a newton.',
        'Before that dust ping even occurred, an unsigned firmware package had compiled, a manual actuator override had rewritten hardware state, and an emergency ticket had been cited minutes before the system generated it.',
        'At least one intelligence stream inside this Bureau cannot be trusted. You have been cleared for an independent forensic audit.',
        'Do not mistake an official record for an accurate record.',
      ],
      incidentSummary:
        'Verify whether the Sector 4 communications blackout was an external hazard or an engineered intelligence deception targeting Citadel infrastructure.',
      missionObjective:
        'Audit visual telemetry stills, verify external & internal source records, reconstruct multi-timezone system logs, and reconcile conflicting personnel statements into a defensible evidentiary record.',
    },
    briefing: {
      situation:
        'Following the 2026-11-18 blackout on Orbital Relay AIB-SAT-04 (14:15:00–14:37:00 UTC), Director Elena Voss halted standard automated escalation after an independent analyst flagged mismatches between the contractor impact claim and internal system telemetry.',
      knownFacts: [
        'Sector 4 orbital telemetry dropped out cleanly for 22 minutes starting at 14:15:00 UTC.',
        'An autonomous hardware Watchdog terminated the outage at 14:37:00 UTC and rolled back system changes.',
        'Two hangar security frames (EV-1A, EV-1B) and two aerial terrain captures show conflicting operational states.',
        'Internal system logs originate from four international hubs recording local wall clocks across UTC, IST (+05:30), EST (-05:00), CET (+01:00), and PST (-08:00).',
      ],
      unresolvedQuestions: [
        'Was Reactor/Hangar image EV-1B benignly recompressed or selectively altered before attachment to override logs?',
        'Which contractor and internal records are authentic, which are irrelevant, and which cannot be authenticated?',
        'Who triggered the hardware override using Emergency Ticket #EM-882 before #EM-882 existed?',
        'Can green ground-console status inside Building 4 coexist with a complete orbital telemetry blackout?',
      ],
      missionObjective:
        'Establish objectively what the evidence proves, what contradicts the official narrative, and what remains unproven without inventing actors or unsupported speculation.',
      operationalInstructions: [
        'Inspect all four forensic cases freely across the 30-minute window; save each section cleanly as you work.',
        'Keep the independent 6-Image Archive Triage tab sealed before final lock; it scores separately from Operation False Horizon.',
        'Verify every timestamp in UTC and cross-check source metadata in the Evidence Locker before locking Final Submission.',
      ],
    },
    caseIntroductions: {
      '1': {
        chapterLabel: 'CHAPTER 1 — THE IMAGE THAT SHOULD NOT EXIST',
        subtitle: 'CASE 1 • VISUAL FORENSICS',
        narrativeIntro:
          'Two still frames were pulled from the same Citadel Briefing Hangar camera feed (CAM-04). One sits in cryptographic vault storage; the other arrived attached to the emergency override docket. At first glance they depict the same room—yet their operational markers disagree.',
        objectivePrompt:
          'Use Side-by-Side, Overlay, and Pixel-Difference tools to determine which frame was compromised, document every altered element visible in the pixels, and explain why encoding artifacts cannot account for the differences.',
      },
      '2': {
        chapterLabel: 'CHAPTER 2 — THE OFFICIAL STORY',
        subtitle: 'CASE 2 • SOURCE VERIFICATION',
        narrativeIntro:
          'The contractor’s escalation report relies on a dramatic external impact claim. Meanwhile, investigators recovered five distinct records across build servers, facility monitors, vendor attachments, orphan audio buffers, and automated Watchdog logs—plus conflicting aerial reconnaissance captures of the Sector 4 terrain.',
        objectivePrompt:
          'Separate verified proof from authentic-but-irrelevant noise, doctored attachments, and unauthenticated fragments. Remember: an unverified snippet is not automatically fabricated, and a genuine facility log is not automatically relevant.',
      },
      '3': {
        chapterLabel: 'CHAPTER 3 — SIX CLOCKS, ONE IMPOSSIBLE TICKET',
        subtitle: 'CASE 3 • TIMELINE RECONSTRUCTION',
        narrativeIntro:
          'Six raw logs arrived from New Delhi, New York, Berlin, Los Angeles, and Vault UTC servers. Conflicting local offsets initially hid how the operations connected—until forensic review checked the emergency ticket referenced inside the hardware actuator override.',
        objectivePrompt:
          'Convert every entry into normalized UTC, order the six events from earliest to latest, pinpoint the causal contradiction, and lock in which records mark the blackout start and Watchdog recovery.',
      },
      '4': {
        chapterLabel: 'CHAPTER 4 — FOUR WITNESSES AFTER LIGHTS OUT',
        subtitle: 'CASE 4 • CONTRADICTORY EVIDENCE',
        narrativeIntro:
          'System logs capture bytes, not human awareness. Four personnel and hotline accounts describe what happened during and before the Sector 4 blackout. One claim appears flatly impossible on the ground if orbit went dark—unless Building 4’s power architecture tells a different story.',
        objectivePrompt:
          'Evaluate all four witness accounts against the authenticated records (including Building 4 isolated auxiliary power log GND-PWR-4B), cite corroborating evidence IDs, and resolve the apparent contradiction.',
      },
    },
    narrativeTransitions: {
      afterCase1:
        'Case 1 Logged — The suspect frame does not merely reflect re-encoding noise; someone swapped the operational state markers and checksum strip inside an identical 960×640 frame. Next: verify the five written records backing the external emergency claim.',
      afterCase2:
        'Case 2 Logged — The 42.0 N impact narrative fails under raw sensor inspection, while Watchdog commit #WD-901 points directly to an unauthorized binary and hardware override. Next: align all multi-timezone timestamps into a single causal chain.',
      afterCase3:
        'Case 3 Logged — Normalized UTC stamps confirm a 5 minute 30 second impossibility: Emergency Ticket #EM-882 was cited before the hull dust ping even created it. Next: test human testimony against the technical timeline.',
      afterCase4:
        'Case 4 Logged — Local Building 4 ground power never shared the compromised orbital telemetry bus. With the false horizon exposed, proceed to Final Review to seal your Bureau dossier and receive Director Voss’s closing transmission.',
    },
    case4AuxiliaryLog: {
      code: 'GND-PWR-4B',
      title: 'Ground Facility Isolated Microgrid Power Ledger (Building 4)',
      sourceSystem: 'FACILITIES-PWR-MICROGRID',
      timestampUtc: '2026-11-18 14:00:00–14:45:00 UTC',
      content:
        'Verified Bus Status: NOMINAL (480V AC Local Backup Feed). Architecture Note: Ground Operations Consoles in Citadel Building 4 operate on an isolated subterranean power circuit physically air-gapped from Orbital Relay AIB-SAT-04 telemetry transport.',
    },
    closingTransmission: {
      speaker: 'Director Elena Voss',
      speakerTitle: 'Director of AIB Operations',
      title: 'FINAL TRANSMISSION — THE HORIZON',
      lines: [
        'Your unit has stripped away the cover story.',
        'Sector 4 did not fall to a random 42-newton meteoroid strike. An external actor forged the crisis threshold while unsigned firmware, a pre-staged valve bypass, and shifted reconnaissance frames nudged our escalation protocols on cue.',
        'The pattern matches strategic influence probes attributed to the Voraxian Dominion—engineered not to batter down the Citadel’s doors, but to make the Bureau blind itself using its own trust pipelines.',
        'Yet one question sits unanswered in our logs: an external fleet cannot issue an internal Bureau ticket number five minutes and thirty seconds before the hull sensor triggers it. Someone inside this building knew how the Citadel would react—and cleared the runway ahead of time.',
      ],
      nextPhaseHook:
        'Dossier sealed under AIB Level 07 custody. Retain your verified timeline and evidence tags—Command is escalating counter-infiltration sweeps into Rounds 4 and 5 to unmask the insider before the Doomsday Vault cycles.',
    },
  },
  characters: [
    {
      id: 'voss',
      name: 'Director Elena Voss',
      position: 'Director of AIB Operations',
      department: 'Executive Command',
      personality: ['Disciplined', 'Strategic', 'Authoritative', 'Composed under crisis'],
      background:
        'Former orbital defense architect who authorized initial Sector 4 emergency lockdown before suspending standard escalation pending independent forensic review.',
      storyRole: 'Authorized the emergency response; demands hard proof before indicting any division.',
      knownInfo: 'Knows initial emergency protocols reacted automatically to the vendor impact ticket.',
      withheldInfo: 'Suspects command-level credentials were pre-positioned prior to 14:10 UTC.',
      dialogueAppearances: ['briefing', 'case1', 'case2', 'case3', 'closing'],
      relatedEvidence: ['EV-1A', 'EV-1B', 'EVT-03', 'EVT-04'],
      participantVisible: true,
      relevantCases: [1, 2, 3],
    },
    {
      id: 'sen',
      name: 'Dr. Mira Sen',
      position: 'Lead Forensic Intelligence Analyst',
      department: 'Independent Audit Directorate',
      personality: ['Observant', 'Methodical', 'Skeptical of unverified assumptions'],
      background:
        'Brought in outside orbital satellite chain of command to audit raw image checksums, CI build logs, and cross-hub UTC offsets.',
      storyRole: 'Guides investigative methodology and exposes inconsistencies without presupposing guilt.',
      knownInfo: 'Sees checksum divergence between Vault capture and bus upload; notices timezone confusion.',
      withheldInfo: 'Has already flagged unsigned Patch-44B staging artifacts for cross-case comparison.',
      dialogueAppearances: ['briefing', 'case1', 'case2', 'case3', 'case4'],
      relatedEvidence: ['EV-1DIFF', 'SRC-2A', 'SRC-2E', 'EVT-03', 'EVT-04', 'GND-PWR-4B'],
      participantVisible: true,
      relevantCases: [1, 2, 3, 4],
    },
    {
      id: 'vale',
      name: 'Dr. Adrian Vale',
      position: 'Chief of Satellite Intelligence Systems',
      department: 'Orbital Telemetry & Publishing',
      personality: ['Technically brilliant', 'Precise', 'Protective of pipeline reliability', 'Cites engineering tolerances first'],
      background:
        'Overlooked AIB-SAT-04 relay telemetry ingestion and automated publishing feeds during November 2026.',
      storyRole: 'Defends satellite publishing architecture and raises clock-drift hypotheses under pressure.',
      knownInfo: 'Understands multi-hub relay buffer lag and compressed still transcoding paths.',
      withheldInfo: 'Knows automated publishing lacked strict signature enforcement for emergency bypass attachments.',
      dialogueAppearances: ['case1', 'case2', 'case3'],
      relatedEvidence: ['EV-1B', 'SRC-2C', 'EVT-05', 'SAT-TERRAIN-A', 'SAT-TERRAIN-B'],
      participantVisible: true,
      relevantCases: [1, 2, 3],
    },
    {
      id: 'rhee',
      name: 'Captain Marcus Rhee',
      position: 'Citadel Security Commander',
      department: 'Citadel Physical & Tactical Security',
      personality: ['Practical', 'Direct', 'Operationally grounded', 'Distrusts paper-only reports'],
      background:
        'Commanded ground physical readiness across Sector 4 bunker entrances during the 22-minute blackout.',
      storyRole: 'Contrasts physical facility readiness against exaggerated external contractor claims.',
      knownInfo: 'Confirmed zero seismic blast tremor or bunker hull alarm accompanied the supposed 42.0 N strike.',
      withheldInfo: 'Quietly placed Citadel Watchdog rollback telemetry under preserved forensic hold.',
      dialogueAppearances: ['case2', 'case4'],
      relatedEvidence: ['SRC-2B', 'SRC-2C', 'SRC-2E', 'WIT-4C', 'SAT-TERRAIN-A'],
      participantVisible: true,
      relevantCases: [2, 4],
    },
    {
      id: 'vance',
      name: 'Dr. Aris Vance',
      position: 'Propulsion & Firmware Integration Lead',
      department: 'Orbital Propulsion Systems',
      personality: ['Confident', 'Experienced', 'Protective of engineering team'],
      background:
        'Oversees orbital thruster & coolant bus patches built on kinetic staging nodes.',
      storyRole: 'Testifies Patch-44B could not have preceded emergency escalation (WIT-4A).',
      knownInfo: 'Maintains team protocol requires signed escalation before compiling emergency patches.',
      withheldInfo: 'Unaware or omitting that WS-KINETIC-09 compiled unsigned Patch-44B.bin at 13:55 UTC.',
      dialogueAppearances: ['case4'],
      relatedEvidence: ['WIT-4A', 'SRC-2A', 'EVT-02'],
      participantVisible: true,
      relevantCases: [4],
    },
    {
      id: 'kim',
      name: 'Duty Officer Kim',
      position: 'Ground Operations Watch Officer',
      department: 'Ground Operations Console (Bldg 4)',
      personality: ['Procedural', 'Detail-oriented', 'Factual'],
      background:
        'Manned Ground Building 4 Console throughout the entire 14:15–14:37 UTC Sector 4 window.',
      storyRole: 'Supplies key eyewitness record showing green local power despite orbital outage (WIT-4B).',
      knownInfo: 'Observed Building 4 console green power and sudden orbital return at 14:37 UTC.',
      withheldInfo: 'Did not inspect off-site satellite relay feed internals during local watch shift.',
      dialogueAppearances: ['case4'],
      relatedEvidence: ['WIT-4B', 'GND-PWR-4B', 'SRC-2E', 'EVT-06'],
      participantVisible: true,
      relevantCases: [4],
    },
    {
      id: 'morgan',
      name: 'Night Custodian Morgan',
      position: 'Citadel Facilities Specialist',
      department: 'Building Operations & Logistics',
      personality: ['Ordinary', 'Observant', 'Literal'],
      background:
        'Maintains daily Citadel lobby logs and vendor gate escorts unrelated to orbital relays.',
      storyRole: 'Provides factual but non-incident catering delivery log to test analytical relevance.',
      knownInfo: 'Logged Lobby B catering delivery cleanly at 11:00 UTC.',
      withheldInfo: 'None — unrelated routine shift activity.',
      dialogueAppearances: ['case4'],
      relatedEvidence: ['WIT-4C', 'SRC-2B'],
      participantVisible: true,
      relevantCases: [4],
    },
    {
      id: 'kharon',
      name: 'Veyr Kharon',
      position: 'Strategic Commander',
      department: 'Voraxian Dominion High Directorate',
      personality: ['Calculating', 'Patient', 'Asymmetric strategist'],
      background:
        'Prefers manipulating an adversary’s trusted telemetry and alert fatigue over costly frontal assaults.',
      storyRole: 'Remote strategic architect behind Operation False Horizon—unrevealed during active cases.',
      knownInfo: 'Understands AIB automatic escalation heuristics respond predictably to high-newton hull strikes.',
      withheldInfo: 'Maintains covert coordination channel with an unmasked Citadel asset prior to Round 5.',
      dialogueAppearances: ['admin-lore'],
      relatedEvidence: ['SRC-2C', 'SRC-2D', 'SAT-TERRAIN-B'],
      participantVisible: false,
      isSpoilerHidden: true,
      relevantCases: [],
    },
  ],
  dialogues: {
    briefing: [
      {
        speakerId: 'voss',
        speakerName: 'Director Elena Voss',
        role: 'Director of AIB Operations',
        line: 'We locked Sector 4 based on an external contractor alert. Four hours later, Dr. Sen’s checksum sweep refused to balance.',
      },
      {
        speakerId: 'sen',
        speakerName: 'Dr. Mira Sen',
        role: 'Independent Forensic Analyst',
        line: 'The outage was real, Director—twenty-two minutes of dark orbit. What fails under scrutiny is every explanation claiming why it started.',
      },
      {
        speakerId: 'voss',
        speakerName: 'Director Elena Voss',
        role: 'Director of AIB Operations',
        line: 'Treat every bureau feed, contractor screenshot, and witness statement as unverified until two independent records agree.',
      },
    ],
    case1: [
      {
        speakerId: 'sen',
        speakerName: 'Dr. Mira Sen',
        role: 'Independent Forensic Analyst',
        line: 'Vault Imaging archived EV-1A at 13:42 UTC. Twenty-two minutes later, EV-1B arrived attached to the emergency actuator override.',
        evidenceRef: 'EV-1A',
      },
      {
        speakerId: 'vale',
        speakerName: 'Dr. Adrian Vale',
        role: 'Chief of Satellite Systems',
        line: 'Orbital bus relays re-quantize stills under bandwidth load, Mira. Telemetry color shifts happen routinely.',
        evidenceRef: 'EV-1B',
      },
      {
        speakerId: 'voss',
        speakerName: 'Director Elena Voss',
        role: 'Director of AIB Operations',
        line: 'Telemetry compression softens gradients, Adrian—it does not rewrite geometric orientation or equipment lock seals. Compare the exact pixel delta.',
        evidenceRef: 'EV-1DIFF',
      },
    ],
    case2: [
      {
        speakerId: 'rhee',
        speakerName: 'Captain Marcus Rhee',
        role: 'Citadel Security Commander',
        line: 'A 42-newton meteoroid strike should have rattled hull dampers across all bunker wings. My duty teams felt nothing.',
        evidenceRef: 'SRC-2C',
      },
      {
        speakerId: 'vale',
        speakerName: 'Dr. Adrian Vale',
        role: 'Chief of Satellite Systems',
        line: 'Our contractor uploaded a vendor summary screenshot, and facilities sent Building 4 sensor logs. Not every discrepancy implies malice—noise happens.',
        evidenceRef: 'SRC-2B',
      },
      {
        speakerId: 'sen',
        speakerName: 'Dr. Mira Sen',
        role: 'Independent Forensic Analyst',
        line: 'Notice we have five records—plus conflicting aerial stills of the outer terrain. Before judging motive, verify which files carry cryptographic proof and which belong elsewhere.',
        evidenceRef: 'SRC-2E',
      },
    ],
    case3: [
      {
        speakerId: 'vale',
        speakerName: 'Dr. Adrian Vale',
        role: 'Chief of Satellite Systems',
        line: 'You are reading raw dumps from New Delhi, New York, Berlin, and Los Angeles. Local daylight clocks easily look out of order.',
        evidenceRef: 'EVT-02',
      },
      {
        speakerId: 'sen',
        speakerName: 'Dr. Mira Sen',
        role: 'Independent Forensic Analyst',
        line: 'I already normalized every offset to UTC, Adrian. Check when Hardware Bus 02 executed the manual override versus when the hull sensor created the emergency ticket it cites.',
        evidenceRef: 'EVT-03',
      },
      {
        speakerId: 'voss',
        speakerName: 'Director Elena Voss',
        role: 'Director of AIB Operations',
        line: 'Wait. If those UTC conversions hold, someone cited an automated emergency authorization before the trigger event existed.',
        evidenceRef: 'EVT-04',
      },
    ],
    case4: [
      {
        speakerId: 'rhee',
        speakerName: 'Captain Marcus Rhee',
        role: 'Citadel Security Commander',
        line: 'Building 4 Ground Ops claims every board stayed green during the blackout, while Propulsion says no firmware was compiled beforehand. Both stories cannot win untouched.',
        evidenceRef: 'WIT-4B',
      },
      {
        speakerId: 'sen',
        speakerName: 'Dr. Mira Sen',
        role: 'Independent Forensic Analyst',
        line: 'Verify the power topology first, Captain. Never assume Building 4 ground consoles draw from the same communications bus as Orbital Relay AIB-SAT-04.',
        evidenceRef: 'GND-PWR-4B',
      },
    ],
  },
  masterTimeline: [
    {
      eventId: 'EVT-01',
      title: 'Baseline Schematic Capture (EV-1A)',
      displayedTimestamp: '2026-11-18 13:42:10 UTC',
      timezone: 'UTC',
      utcTimestamp: '2026-11-18T13:42:10Z',
      sourceSystem: 'AIB-VAULT-IMAGING',
      description: 'Authenticated Vault capture EV-1A saved cleanly with yellow upright emblem, LOCKED crate, and checksum CHK-4A19.',
      evidenceAssociations: ['EV-1A', 'EVT-01'],
      relatedCharacters: ['voss', 'sen'],
      participantKnown: 'Earliest verified pre-incident visual baseline.',
      establishes: 'Nominal operational state prior to any patch compile or emergency alert.',
      authentic: true,
      relevant: true,
      intentionalContradictions: 'Contrasts sharply with EV-1B attached 22m20s later in EVT-03.',
    },
    {
      eventId: 'EVT-02',
      title: 'Patch-44B Staging Binary Compiled',
      displayedTimestamp: '2026-11-18 19:25:00 +05:30 IST',
      timezone: 'UTC+05:30',
      utcTimestamp: '2026-11-18T13:55:00Z',
      sourceSystem: 'BUILD-CI-KINETIC',
      description: 'Workstation WS-KINETIC-09 finishes compiling unsigned Patch-44B.bin 15 minutes before the dust ping.',
      evidenceAssociations: ['SRC-2A', 'EVT-02', 'WIT-4A'],
      relatedCharacters: ['vance', 'sen'],
      participantKnown: '19:25 IST = 13:55 UTC build receipt #BLD-449.',
      establishes: 'Directly disproves Dr. Vance’s claim (WIT-4A) that Patch-44B was only compiled after 14:10 UTC.',
      authentic: true,
      relevant: true,
      intentionalContradictions: 'Pre-stages unsigned code 20 minutes before the blackout.',
    },
    {
      eventId: 'EVT-03',
      title: 'Manual Valve B3 Override (+45 deg) Executed',
      displayedTimestamp: '2026-11-18 09:04:30 -05:00 EST',
      timezone: 'UTC-05:00',
      utcTimestamp: '2026-11-18T14:04:30Z',
      sourceSystem: 'REACTOR-BUS-02',
      description: 'Executes hardware override, attaches altered schematic EV-1B (red inverted emblem, BYPASS crate, CHK-9B42), and cites Emergency Ticket #EM-882.',
      evidenceAssociations: ['EV-1B', 'EVT-03', 'WIT-4A'],
      relatedCharacters: ['vale', 'voss'],
      participantKnown: '09:04:30 EST = 14:04:30 UTC.',
      establishes: 'Smoking-gun causal contradiction: references #EM-882 exactly 5m30s before EVT-04 generated #EM-882.',
      authentic: true,
      relevant: true,
      intentionalContradictions: 'Cites future ticket #EM-882 (14:04:30 UTC < 14:10:00 UTC).',
    },
    {
      eventId: 'EVT-04',
      title: 'Exterior Micro-Dust Ping (0.4 N) & #EM-882 Issued',
      displayedTimestamp: '2026-11-18 15:10:00 +01:00 CET',
      timezone: 'UTC+01:00',
      utcTimestamp: '2026-11-18T14:10:00Z',
      sourceSystem: 'HULL-SENSOR-NET',
      description: 'Hull acoustic sensor records minor 0.4 N dust ping (later falsified as 42.0 N in SRC-2C) and auto-generates Ticket #EM-882.',
      evidenceAssociations: ['SRC-2C', 'EVT-04'],
      relatedCharacters: ['rhee', 'voss', 'sen'],
      participantKnown: '15:10:00 CET = 14:10:00 UTC.',
      establishes: 'Proves benign physical impulse and proves #EM-882 did not exist prior to 14:10:00 UTC.',
      authentic: true,
      relevant: true,
      intentionalContradictions: '0.4 N contradicts vendor screenshot SRC-2C (42.0 N); creation time falsifies EVT-03 authorization.',
    },
    {
      eventId: 'EVT-05',
      title: 'Orbital Sector 4 Telemetry Blackout Begins',
      displayedTimestamp: '2026-11-18 06:15:00 -08:00 PST',
      timezone: 'UTC-08:00',
      utcTimestamp: '2026-11-18T14:15:00Z',
      sourceSystem: 'ORBITAL-RELAY-CORE',
      description: 'Unsigned Patch-44B activates against overridden coolant state; orbital relay ingestion for Sector 4 cuts out for exactly 22 minutes.',
      evidenceAssociations: ['EVT-05', 'WIT-4B', 'GND-PWR-4B'],
      relatedCharacters: ['vale', 'kim'],
      participantKnown: '06:15:00 PST = 14:15:00 UTC.',
      establishes: 'Defines exact outage onset (14:15:00 -> 14:37:00 UTC = 22 minutes), scoped to orbital relay rather than Building 4 ground power.',
      authentic: true,
      relevant: true,
      intentionalContradictions: 'Telemetry blackout coincides with Watchdog countdown.',
    },
    {
      eventId: 'EVT-06',
      title: 'Hardware Watchdog Failover & Restoration',
      displayedTimestamp: '2026-11-18 14:37:00 UTC',
      timezone: 'UTC',
      utcTimestamp: '2026-11-18T14:37:00Z',
      sourceSystem: 'AIB-INCIDENT-LEDGER',
      description: 'Autonomous hardware Watchdog (#WD-901) expires after 22m blackout, quarantines unsigned Patch-44B, resets Valve B3 to 0 deg, and restores Sector 4 telemetry in 1.8s.',
      evidenceAssociations: ['SRC-2E', 'EVT-06', 'WIT-4B'],
      relatedCharacters: ['rhee', 'sen', 'kim'],
      participantKnown: '14:37:00 UTC.',
      establishes: 'Corroborates exact recovery event and verifies Watchdog rollback fixed the outage (supporting SRC-2E & WIT-4B).',
      authentic: true,
      relevant: true,
      intentionalContradictions: 'None — cryptographic TPM root seal.',
    },
  ],
  case1JudgeRubric: {
    maxPoints: 25,
    expectedObservations: [
      'Identifies EV-1B as the compromised record compared to authenticated Vault baseline EV-1A.',
      'Notes the chest emblem changed from a yellow upright triangle (EV-1A) to a red inverted triangle with crossed diagonal strokes (EV-1B).',
      'Notes the red cargo/equipment crate label on the right changed from LOCKED (EV-1A) to BYPASS (EV-1B).',
      'Notes the integrity/footer stamp changed from CHK-4A19 (EV-1A) to CHK-9B42 (EV-1B) while the wall clock (14:00 UTC), room architecture, figure stance, lighting, and 960x640 dimensions remained fixed.',
      'Explains why uniform JPEG compression, color grading shifts, or accidental cropping/scaling cannot invent new semantic text ("BYPASS"), swap checksum strings, or invert/recolor a single emblem while keeping surrounding pixels identically aligned.',
      'Clearly bounds what is proved vs unproven: proves localized semantic tampering of EV-1B, while not yet proving on its own which human operator edited the file.',
    ],
    minimumReasoning:
      'Correctly selects EV-1B as compromised and mentions at least two visible changes (e.g., yellow vs red triangle emblem and LOCKED vs BYPASS crate text) with a basic note that compression would not alter words.',
    strongReasoning:
      'Accurately documents all three altered regions (chest crest shape/color, crate seal LOCKED->BYPASS, header/checksum CHK-4A19->CHK-9B42), uses Pixel Diff/Overlay evidence, and cites matching 960x640 geometry and stationary pixels to rule out crop/scale/lossy compression.',
    excellentReasoning:
      'Delivers complete pixel-diff localization plus operational significance (mimicking bypassed/hostile operational state) AND epistemic restraint: explains clearly what the images prove (intentional post-capture asset manipulation) vs what they do not yet establish (individual culprit identity).',
    commonMistakes: [
      'Blaming uniform JPEG compression or brightness/gamma drift for semantic text changes (LOCKED -> BYPASS).',
      'Saying EV-1A was cropped or resized without checking exact 960x640 alignment in Overlay/Diff.',
      'Inventing non-existent background alterations (e.g., claiming the wall clock changed when both read 14:00 UTC, or fabricating unshown coordinates).',
      'Overclaiming who performed the edit purely from the hangar still without timeline/build logs.',
    ],
    fullCreditExample:
      'EV-1B is compromised. Overlaying EV-1A and EV-1B and inspecting EV-1DIFF reveals identical 960x640 alignment, unchanged background geometry, and identical 14:00 UTC wall clock, ruling out scaling, cropping, or global recompression. All pixel changes isolate cleanly to three intentional edits: (1) chest emblem shifted from yellow upright triangle to red inverted crossed triangle, (2) right crate label changed from LOCKED to BYPASS, and (3) checksum tag replaced from CHK-4A19 to CHK-9B42. This proves EV-1B was deliberately modified to show a bypass state, though authorship requires cross-referencing hardware/build logs.',
    partialCreditExample:
      'EV-1B is fake because the chest logo is red instead of yellow and the red box says BYPASS instead of LOCKED.',
    zeroCreditExample:
      'Both pictures look the same except maybe slight lighting or JPEG compression quality differences.',
  },
  privateAnswerKeyMeta: {
    'CASE-1': {
      title: 'Case 1 — The Altered Hangar Still',
      correctAnswer: 'Q1.1: EV-1B | Q1.2: Judge-evaluated forensic explanation (0–25 pts)',
      reasoning:
        'EV-1B shows localized semantic alterations (red inverted emblem, BYPASS crate tag, CHK-9B42) inside an unscaled, identically aligned 960x640 frame matching EV-1A.',
      evidenceReferences: ['EV-1A', 'EV-1B', 'EV-1DIFF'],
      relevantTimestamps: 'EV-1A: 13:42:10 UTC | EV-1B uploaded: 14:04:30 UTC',
      distractorNotes: 'EV-1A is the authenticated cryptographic Vault original.',
      scoringMethod: 'Judge Evaluated (0–25 marks using Case 1 Rubric)',
      commonMistakes: 'Claiming JPEG compression changed emblem geometry or failing to rule out crop/resize.',
    },
    'CASE-2': {
      title: 'Case 2 — The Meteoroid Cover Story',
      correctAnswer:
        'SRC-2A: AUTHENTIC_RELEVANT | SRC-2B: AUTHENTIC_IRRELEVANT | SRC-2C: ALTERED_OR_FABRICATED | SRC-2D: INSUFFICIENT_TO_VERIFY | SRC-2E: AUTHENTIC_RELEVANT | Support: SRC-2E (or SRC-2A) | Misleading: SRC-2C | Overall Status: CONTRADICTED',
      reasoning:
        'SRC-2A proves Patch-44B existed 20m prior to blackout; SRC-2E proves autonomous Watchdog rollback cleared the outage; SRC-2B is valid Building 4 HVAC data unrelated to orbit; SRC-2C splices "42.0 N" over raw "0.4 N"; SRC-2D lacks provenance, workstation ID, timestamp, or speaker auth.',
      evidenceReferences: ['SRC-2A', 'SRC-2B', 'SRC-2C', 'SRC-2D', 'SRC-2E', 'SAT-TERRAIN-A', 'SAT-TERRAIN-B'],
      relevantTimestamps: '13:55 UTC (SRC-2A), 14:05 UTC (SRC-2B), 14:10 UTC (SRC-2C), 14:37 UTC (SRC-2E)',
      distractorNotes: 'Do not mark genuine HVAC log (SRC-2B) as fabricated, nor orphan clip (SRC-2D) as fabricated without chain-of-custody proof.',
      scoringMethod: 'Auto-Scored 25 pts (3×5 classifications + 5 support + 3 misleading + 2 claim status)',
      commonMistakes: 'Confusing AUTHENTIC_IRRELEVANT (SRC-2B) or INSUFFICIENT_TO_VERIFY (SRC-2D) with ALTERED_OR_FABRICATED.',
    },
    'CASE-3': {
      title: 'Case 3 — Six Clocks, One Impossible Ticket',
      correctAnswer:
        'Order: EVT-01 -> EVT-02 -> EVT-03 -> EVT-04 -> EVT-05 -> EVT-06 | Contradiction: INC_PRE_STAGED_TICKET ("EVT-03 references emergency ticket EM-882 before EVT-04 generated that ticket") | Blackout Start: EVT-05 | Recovery: EVT-06',
      reasoning:
        'Normalized UTC: EVT-01 (13:42:10), EVT-02 (13:55:00 from +05:30), EVT-03 (14:04:30 from -05:00), EVT-04 (14:10:00 from +01:00), EVT-05 (14:15:00 from -08:00), EVT-06 (14:37:00). EVT-03 cites #EM-882 exactly 5 minutes 30 seconds before EVT-04 created #EM-882. Blackout runs 22 minutes (14:15 -> 14:37 UTC).',
      evidenceReferences: ['EVT-01', 'EVT-02', 'EVT-03', 'EVT-04', 'EVT-05', 'EVT-06'],
      relevantTimestamps: '13:42:10Z -> 13:55:00Z -> 14:04:30Z -> 14:10:00Z -> 14:15:00Z -> 14:37:00Z',
      distractorNotes: '5m30s causal contradiction is NOT timezone sync drift, and is NOT a 7-minute offset.',
      scoringMethod: 'Auto-Scored 25 pts (15 pairwise chronological ordering + 10 objective contradiction choice)',
      commonMistakes: 'Sorting by wall-clock strings instead of converting IST/EST/CET/PST into UTC.',
    },
    'CASE-4': {
      title: 'Case 4 — Four Witnesses After Lights Out',
      correctAnswer:
        'WIT-4A: CONTRADICTED | WIT-4B: SUPPORTED | WIT-4C: NOT_RELEVANT | WIT-4D: INSUFFICIENT_EVIDENCE | Reconciliation: REC_ISOLATED_CIRCUIT',
      reasoning:
        'WIT-4A is contradicted by SRC-2A (13:55 UTC compile) & EVT-03 (14:04:30 UTC pre-EM-882 override). WIT-4B is corroborated by BOTH Building 4 isolated power ledger GND-PWR-4B (local feed stayed nominal 14:00–14:45 UTC) AND Watchdog rollback SRC-2E/EVT-06 restoring orbital telemetry at 14:37 UTC. WIT-4C is an unrelated 11:00 UTC catering log; WIT-4D lacks caller/date/system logs.',
      evidenceReferences: ['WIT-4A', 'WIT-4B', 'WIT-4C', 'WIT-4D', 'SRC-2A', 'SRC-2E', 'EVT-02', 'EVT-03', 'EVT-06', 'GND-PWR-4B'],
      relevantTimestamps: '11:00 UTC (WIT-4C), 14:15–14:37 UTC (WIT-4B), 13:55/14:10 UTC (WIT-4A)',
      distractorNotes: 'Kim seeing green console lights does NOT contradict an orbital telemetry drop because ground consoles run on an air-gapped microgrid.',
      scoringMethod: 'Auto-Scored 25 pts (4×4 witness classifications + 5 evidence citation + 4 reconciliation choice)',
      commonMistakes: 'Marking Kim CONTRADICTED by conflating local Building 4 power with orbital relay telemetry, or marking Morgan CONTRADICTED.',
    },
  },
};

/**
 * Removes admin/judge-only secrets, answer keys, private rubrics, and spoiler characters
 * before delivering Operation False Horizon CMS content to participants.
 */
export function sanitizeOperationFalseHorizonForParticipant(
  doc: OperationFalseHorizonDocument,
  options?: { unlockedCaseTransition?: number }
) {
  const safeCharacters = (doc.characters ?? [])
    .filter((c) => c.participantVisible && !c.isSpoilerHidden)
    .map((c) => ({
      id: c.id,
      name: c.name,
      position: c.position,
      department: c.department,
      personality: c.personality,
      storyRole: c.storyRole,
      relevantCases: c.relevantCases ?? [],
      relatedEvidence: c.relatedEvidence ?? [],
    }));

  const safeMasterTimelineOverview = (doc.masterTimeline ?? []).map((evt) => ({
    eventId: evt.eventId,
    title: evt.title,
    displayedTimestamp: evt.displayedTimestamp,
    timezone: evt.timezone,
    sourceSystem: evt.sourceSystem,
  }));

  void options;

  return {
    story: doc.story,
    characters: safeCharacters,
    dialogues: doc.dialogues,
    timelineOverview: safeMasterTimelineOverview,
  };
}
