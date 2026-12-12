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
    sectorLabel: 'MOUNTAIN INSTALLATION // SECTOR 4',
    openingTransmission: {
      title: 'THE ALERT — A MANUFACTURED CRISIS',
      classificationBadge: 'AIB CLASSIFIED BRIEFING • LEVEL 07',
      lines: [
        'Earlier today, an emergency alert claimed a meteorite struck right beside our remote mountain headquarters, damaging outside communication lines for 22 minutes.',
        'Security teams were immediately ordered out to the crash site—leaving the secret base lightly guarded.',
        'We now have reason to believe the Void Dominion bribed someone inside our own organization to fake this emergency as a diversion.',
        'You have been appointed by the Avengers Intelligence Bureau to examine the recovered images, documents, timestamps, and witness interviews to uncover what really happened.',
      ],
      incidentSummary:
        'Separate genuine records from manipulated evidence, reconstruct the true sequence of events, and prove how the meteorite diversion worked.',
      missionObjective:
        'Inspect all four forensic cases and trace how the Void Dominion and a suspected insider misled the Bureau’s emergency response.',
    },
    briefing: {
      situation:
        'An external contractor reported a violent 42.0 N meteorite impact near the Sector 4 mountain compound at 14:10 UTC on 18 November 2026. Five minutes later, outside communication lines went dark until 14:37 UTC while response teams rushed away from headquarters.',
      knownFacts: [
        'Outside communications went offline cleanly for 22 minutes (14:15 to 14:37 UTC) before an automated security reset restored them.',
        'Two satellite photos of the mountain valley disagree on where the impact crater is located.',
        'System logs arrived from five cities in different time zones—which must be converted to the same clock (UTC) to see what actually happened first.',
      ],
      unresolvedQuestions: [
        'Which satellite photo shows the true crater site, and which one was altered to fake an attack on the base?',
        'Which contractor, dispatch, audio, environmental, and security records can actually be trusted?',
        'Why does an internal security override cite an emergency ticket number before the incident alert was created?',
        'Who among the witnesses is contradicting the recovered timeline, and who is telling the truth?',
      ],
      missionObjective:
        'Move freely between the 6-Image Archive Triage and Cases 1–4 across the 30-minute window. Save each section as you work, and let your Designated Team Submitter lock Final Submission before time expires.',
      operationalInstructions: [
        'Complete the 6-Image Archive Triage tab independently (automatically scored).',
        'Solve Cases 1–4 in any order. Case 1 is graded by Judges; Cases 2–4 are automatically scored.',
        'Always convert local times to UTC before ordering logs, and check whether each piece of evidence actually relates to the incident.',
      ],
    },
    caseIntroductions: {
      '1': {
        chapterLabel: 'CASE 1 — THE FALSE IMPACT SITE',
        subtitle: 'VISUAL FORENSICS',
        narrativeIntro:
          'The Void Dominion’s operation appears to have begun with a satellite intelligence report identifying a meteorite impact near a remote mountain installation. That report triggered an emergency response, sending multiple security units towards the crash location. However, a second satellite image recovered from the original intelligence archive tells a different story. Both images depict the same mountains, roads, dry riverbed, and buildings—yet one of them has been manipulated.',
        objectivePrompt:
          'Compare the two satellite images. Which image shows the authentic meteorite impact site, and which image was manipulated to mislead the investigation?',
      },
      '2': {
        chapterLabel: 'CASE 2 — WHO IS LYING?',
        subtitle: 'SOURCE VERIFICATION',
        narrativeIntro:
          'The emergency response was launched after an external contractor claimed a meteorite strike severed the facility’s communication lines. Investigators recovered five separate records from our systems and external files. Some are genuine and crucial, one is genuine but completely unrelated, one contains altered numbers, and one lacks enough proof to confirm either way.',
        objectivePrompt:
          'Examine each record carefully, classify how trustworthy and relevant it is, then identify the strongest supporting source, the manipulated source, and the overall verdict on the contractor’s claim.',
      },
      '3': {
        chapterLabel: 'CASE 3 — WHAT HAPPENED FIRST?',
        subtitle: 'TIMELINE RECONSTRUCTION',
        narrativeIntro:
          'Six operational logs have been recovered from New Delhi, New York, Berlin, Los Angeles, and the Central Vault. Because each city saved its timestamp in local time, the events looked out of order—hiding a critical clue about when the emergency response actually started.',
        objectivePrompt:
          'Convert all six timestamps into UTC, arrange the events from earliest (#1) to latest (#6), and select the statement that exposes the impossible sequence.',
      },
      '4': {
        chapterLabel: 'CASE 4 — FOUR PEOPLE, ONE TRUTH',
        subtitle: 'WITNESS INVESTIGATION',
        narrativeIntro:
          'After communications returned, investigators interviewed four people: a senior operations officer, the night security guard, a facility staff member, and an anonymous caller. One claims nothing was prepared ahead of time; another says her lobby monitors stayed green throughout the outage.',
        objectivePrompt:
          'Compare every interview against the recovered records (including the lobby power log GND-PWR-4B), classify each witness, select the supporting evidence IDs, and explain why the guard’s green monitors do not contradict the outage.',
      },
    },
    narrativeTransitions: {
      afterCase1:
        'Case 1 Saved — The crater in the left image sits suspiciously beside the base roads with no real damage around it, while the right image keeps the crater across the dry riverbed. Next: inspect the five written records used to justify the alert.',
      afterCase2:
        'Case 2 Saved — The contractor report falls apart against the raw sensor data, and the dispatch log raises serious questions about timing. Next: convert the multi-city timestamps into one shared clock.',
      afterCase3:
        'Case 3 Saved — Converting to UTC proves someone used Emergency Ticket #EM-882 over five minutes before the ticket existed. Next: test the four witness interviews against these facts.',
      afterCase4:
        'Case 4 Saved — You have connected the fake satellite photo, the altered damage figure, the impossible ticket timing, and the contradictory witness claim. Open Final Submit to lock your team’s answers.',
    },
    case4AuxiliaryLog: {
      code: 'GND-PWR-4B',
      title: 'Building 4 Lobby Local Backup Power Log',
      sourceSystem: 'FACILITY POWER MONITOR',
      timestampUtc: '2026-11-18 • 14:00 to 14:45 UTC',
      content:
        'Verified Log: The Building 4 security desk and lobby lights run on an independent local backup power supply inside the base. This local circuit stayed normal the entire time and is completely separate from the outside communication line.',
    },
    closingTransmission: {
      speaker: 'Director Elena Voss',
      speakerTitle: 'Director of AIB Operations',
      title: 'INVESTIGATION SUMMARY — OPERATION FALSE HORIZON',
      lines: [
        'Your findings expose the entire diversion.',
        'A small dust vibration of 0.4 N was exaggerated into a 42.0 N strike, paired with an edited satellite photo placing a crater beside our mountain gates to draw security away.',
        'Meanwhile, an internal emergency order was prepared at 13:55 UTC, and someone executed a manual security gate override using Ticket #EM-882 five minutes and thirty seconds before the sensor ever generated it.',
        'The Void Dominion planned the distraction—but only someone inside our own network could stage an internal order and cite an unreleased ticket number ahead of time. Command is locking your dossier and launching Rounds 4 and 5 to unmask the insider.',
      ],
      nextPhaseHook:
        'Case dossier complete. Review your status below and submit when your team is ready.',
    },
  },
  characters: [
    {
      id: 'voss',
      name: 'Director Elena Voss',
      position: 'Director of AIB Operations',
      department: 'Executive Command',
      personality: ['Focused', 'Direct', 'Strategic'],
      background: 'Authorized the emergency response initially; suspended normal protocol once anomalies surfaced.',
      storyRole: 'Commands the investigation and briefs the team.',
      knownInfo: 'Knows security patrols left headquarters because of the crater alert.',
      withheldInfo: 'Suspects a high-clearance insider leaked system states to the Void Dominion.',
      dialogueAppearances: ['briefing', 'case1', 'case3', 'closing'],
      relatedEvidence: ['EV-1A', 'EV-1B', 'EVT-03', 'EVT-04'],
      participantVisible: true,
      relevantCases: [1, 3],
    },
    {
      id: 'sen',
      name: 'Dr. Mira Sen',
      position: 'Lead Forensic Analyst',
      department: 'Intelligence Audit Unit',
      personality: ['Sharp', 'Methodical', 'Evidence-driven'],
      background: 'Audits satellite archives, system timestamps, and witness consistency.',
      storyRole: 'Spots contradictions and guides the team toward hard evidence.',
      knownInfo: 'Discovered the second archival satellite frame and the multi-timezone logs.',
      withheldInfo: 'Flagged early dispatch activity from New Delhi for Case 2 & 3 cross-check.',
      dialogueAppearances: ['briefing', 'case1', 'case2', 'case3', 'case4'],
      relatedEvidence: ['EV-1DIFF', 'SRC-2A', 'SRC-2E', 'EVT-03', 'EVT-04', 'GND-PWR-4B'],
      participantVisible: true,
      relevantCases: [1, 2, 3, 4],
    },
    {
      id: 'vale',
      name: 'Dr. Adrian Vale',
      position: 'Satellite Systems Lead',
      department: 'Orbital Imagery & Feeds',
      personality: ['Analytical', 'Careful', 'Initially skeptical'],
      background: 'Manages satellite feeds and regional clock logs.',
      storyRole: 'Points out why local clocks look confusing before UTC conversion.',
      knownInfo: 'Sees satellite imagery discrepancy and five-city log timestamps.',
      withheldInfo: 'Unsure how the edited crater image entered contractor escalation channels.',
      dialogueAppearances: ['case1', 'case2', 'case3'],
      relatedEvidence: ['EV-1A', 'EV-1B', 'EVT-05'],
      participantVisible: true,
      relevantCases: [1, 2, 3],
    },
    {
      id: 'rhee',
      name: 'Captain Marcus Rhee',
      position: 'Facility Security Commander',
      department: 'Base Security',
      personality: ['Practical', 'Observant', 'Alert'],
      background: 'Led patrol units during the emergency diversion.',
      storyRole: 'Confirms there was no actual blast damage near the mountain entrance.',
      knownInfo: 'Found no scorch debris or broken roads near the left mountain slope.',
      withheldInfo: 'Preserved automated recovery log SRC-2E for the investigation.',
      dialogueAppearances: ['case2', 'case4'],
      relatedEvidence: ['SRC-2C', 'SRC-2E', 'GND-PWR-4B'],
      participantVisible: true,
      relevantCases: [2, 4],
    },
    {
      id: 'vance',
      name: 'Marcus Vance',
      position: 'Senior Operations Officer',
      department: 'Operations Dispatch',
      personality: ['Defensive', 'Measured'],
      background: 'Supervised emergency response dispatch systems.',
      storyRole: 'Claims no emergency dispatch was prepared before 14:10 UTC (WIT-4A).',
      knownInfo: 'Insists operations reacted strictly after the meteorite alert.',
      withheldInfo: 'Contradicted by 13:55 UTC pre-staged dispatch record SRC-2A / EVT-02.',
      dialogueAppearances: ['case4'],
      relatedEvidence: ['WIT-4A', 'SRC-2A', 'EVT-02'],
      participantVisible: true,
      relevantCases: [4],
    },
    {
      id: 'kim',
      name: 'Officer Hannah Kim',
      position: 'Night Security Guard',
      department: 'Building 4 Lobby Security',
      personality: ['Calm', 'Factual', 'Observant'],
      background: 'Worked the Building 4 lobby security desk throughout the incident.',
      storyRole: 'Reports green lobby lights and monitors from 14:15 to 14:37 UTC (WIT-4B).',
      knownInfo: 'Saw external alert clear at 14:37 UTC when communications returned.',
      withheldInfo: 'None — completely accurate witness.',
      dialogueAppearances: ['case4'],
      relatedEvidence: ['WIT-4B', 'GND-PWR-4B', 'SRC-2E', 'EVT-06'],
      participantVisible: true,
      relevantCases: [4],
    },
    {
      id: 'morgan',
      name: 'Leo Morgan',
      position: 'Facility Support Staff',
      department: 'Building Services',
      personality: ['Routine-focused', 'Helpful'],
      background: 'Handles daytime deliveries and lobby logs.',
      storyRole: 'Logged a routine noon lunch delivery unrelated to the afternoon incident (WIT-4C).',
      knownInfo: 'Signed in catering van at 11:00 UTC.',
      withheldInfo: 'None — unrelated routine event.',
      dialogueAppearances: ['case4'],
      relatedEvidence: ['WIT-4C', 'SRC-2B'],
      participantVisible: true,
      relevantCases: [4],
    },
    {
      id: 'insider',
      name: 'Unmasked Void Dominion Operative',
      position: 'Internal Collaborator',
      department: 'Unknown Division',
      personality: ['Calculated', 'Covert'],
      background: 'Bribed by the Void Dominion to plant the fake crater report, pre-stage the dispatch, and trigger the diversion.',
      storyRole: 'Hidden insider whose identity carries forward into Rounds 4 and 5.',
      knownInfo: 'Had access to emergency ticket numbering before 14:10 UTC.',
      withheldInfo: 'True identity remains classified until later rounds.',
      dialogueAppearances: ['admin-lore'],
      relatedEvidence: ['EV-1A', 'SRC-2C', 'EVT-02', 'EVT-03'],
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
        role: 'Command',
        line: 'We pulled security units out of headquarters because an alert warned of a meteorite hitting right next to our mountain compound.',
      },
      {
        speakerId: 'sen',
        speakerName: 'Dr. Mira Sen',
        role: 'Forensic Analyst',
        line: 'Before teams even arrived, outside communications went dark—and our recovered files show someone engineered that panic deliberately.',
      },
    ],
    case1: [
      {
        speakerId: 'sen',
        speakerName: 'Dr. Mira Sen',
        role: 'Forensic Analyst',
        line: 'Look closely at where the crater sits in both images compared to the roads, dry riverbed, and mountain base tunnels.',
        evidenceRef: 'EV-1A',
      },
      {
        speakerId: 'vale',
        speakerName: 'Dr. Adrian Vale',
        role: 'Satellite Lead',
        line: 'The contractor used the Left Image to justify sending every patrol toward the bunker entrance. Compare it directly with our Right archive copy.',
        evidenceRef: 'EV-1B',
      },
    ],
    case2: [
      {
        speakerId: 'rhee',
        speakerName: 'Captain Marcus Rhee',
        role: 'Security Commander',
        line: 'A massive 42.0 N impact right above our tunnels should have shaken the facility. My team felt nothing at all.',
        evidenceRef: 'SRC-2C',
      },
      {
        speakerId: 'sen',
        speakerName: 'Dr. Mira Sen',
        role: 'Forensic Analyst',
        line: 'Check every one of these five records carefully. A genuine log isn’t always relevant, and a suspicious clip isn’t proven unless we can trace who sent it.',
        evidenceRef: 'SRC-2B',
      },
    ],
    case3: [
      {
        speakerId: 'vale',
        speakerName: 'Dr. Adrian Vale',
        role: 'Satellite Lead',
        line: 'These six server entries came from different countries, so their clocks look messy at first glance.',
        evidenceRef: 'EVT-02',
      },
      {
        speakerId: 'sen',
        speakerName: 'Dr. Mira Sen',
        role: 'Forensic Analyst',
        line: 'Convert all six to UTC first. Look closely at when Emergency Ticket #EM-882 was first used versus when it was actually created.',
        evidenceRef: 'EVT-03',
      },
    ],
    case4: [
      {
        speakerId: 'rhee',
        speakerName: 'Captain Marcus Rhee',
        role: 'Security Commander',
        line: 'Guard Kim swears her lobby desk monitors stayed green during the whole 22-minute outage, while Officer Vance claims no dispatch existed before 14:10 UTC.',
        evidenceRef: 'WIT-4B',
      },
      {
        speakerId: 'sen',
        speakerName: 'Dr. Mira Sen',
        role: 'Forensic Analyst',
        line: 'Check Building 4’s power setup (GND-PWR-4B) and test every statement against the actual timeline.',
        evidenceRef: 'GND-PWR-4B',
      },
    ],
  },
  masterTimeline: [
    {
      eventId: 'EVT-01',
      title: 'Authentic Satellite Archive Saved (EV-1B)',
      displayedTimestamp: '2026-11-18 13:40:00 UTC',
      timezone: 'UTC',
      utcTimestamp: '2026-11-18T13:40:00Z',
      sourceSystem: 'INTELLIGENCE ARCHIVE',
      description: 'Original satellite image (Right Image EV-1B) showing the crater on the distant upper-right hillside is saved cleanly before any alerts.',
      evidenceAssociations: ['EV-1B', 'EVT-01'],
      relatedCharacters: ['vale', 'sen'],
      participantKnown: 'Baseline satellite capture prior to diversion.',
      establishes: 'Confirms true crater location far across the dry riverbed.',
      authentic: true,
      relevant: true,
      intentionalContradictions: 'Contradicts left-crater fake photo EV-1A.',
    },
    {
      eventId: 'EVT-02',
      title: 'Diversion Dispatch Order Prepared Early',
      displayedTimestamp: '2026-11-18 19:25:00 +05:30 IST',
      timezone: 'IST (UTC+05:30)',
      utcTimestamp: '2026-11-18T13:55:00Z',
      sourceSystem: 'DISPATCH MIRROR (NEW DELHI)',
      description: 'Emergency diversion instructions for Sector 4 are prepared on the dispatch server 15 minutes before the meteorite alert.',
      evidenceAssociations: ['SRC-2A', 'EVT-02', 'WIT-4A'],
      relatedCharacters: ['vance', 'sen'],
      participantKnown: '19:25 IST = 13:55 UTC.',
      establishes: 'Disproves Marcus Vance (WIT-4A) claiming no dispatch prep occurred before 14:10 UTC.',
      authentic: true,
      relevant: true,
      intentionalContradictions: 'Prepared before the emergency even happened.',
    },
    {
      eventId: 'EVT-03',
      title: 'Manual Security Override Using Ticket #EM-882',
      displayedTimestamp: '2026-11-18 09:04:30 -05:00 EST',
      timezone: 'EST (UTC-05:00)',
      utcTimestamp: '2026-11-18T14:04:30Z',
      sourceSystem: 'SECURITY CONSOLE (NEW YORK)',
      description: 'Someone executes a manual gate/comms override citing authorization "Emergency Ticket #EM-882" and attaches fabricated satellite image EV-1A.',
      evidenceAssociations: ['EV-1A', 'EVT-03', 'WIT-4A'],
      relatedCharacters: ['voss', 'sen'],
      participantKnown: '09:04:30 EST = 14:04:30 UTC.',
      establishes: 'Smoking-gun contradiction: #EM-882 was cited 5 minutes 30 seconds before EVT-04 generated it.',
      authentic: true,
      relevant: true,
      intentionalContradictions: 'Uses Ticket #EM-882 before Ticket #EM-882 existed.',
    },
    {
      eventId: 'EVT-04',
      title: 'Minor 0.4 N Bump Logged & Ticket #EM-882 Created',
      displayedTimestamp: '2026-11-18 15:10:00 +01:00 CET',
      timezone: 'CET (UTC+01:00)',
      utcTimestamp: '2026-11-18T14:10:00Z',
      sourceSystem: 'OUTPOST SENSOR (BERLIN HUB)',
      description: 'Outer perimeter sensor records a harmless 0.4 N vibration bump and automatically generates Emergency Ticket #EM-882 for routine check.',
      evidenceAssociations: ['SRC-2C', 'EVT-04'],
      relatedCharacters: ['rhee', 'voss'],
      participantKnown: '15:10:00 CET = 14:10:00 UTC.',
      establishes: 'Proves contractor report SRC-2C falsified 0.4 N into 42.0 N, and proves #EM-882 was created at 14:10 UTC.',
      authentic: true,
      relevant: true,
      intentionalContradictions: '0.4 N falsified to 42.0 N; created 5m30s AFTER EVT-03 cited it.',
    },
    {
      eventId: 'EVT-05',
      title: 'Outside Communication Line Goes Offline',
      displayedTimestamp: '2026-11-18 06:15:00 -08:00 PST',
      timezone: 'PST (UTC-08:00)',
      utcTimestamp: '2026-11-18T14:15:00Z',
      sourceSystem: 'MAIN COMMS HUB (LOS ANGELES)',
      description: 'External communications for Sector 4 cut out for exactly 22 minutes while patrol teams are away inspecting the fake crash coordinates.',
      evidenceAssociations: ['EVT-05', 'WIT-4B', 'GND-PWR-4B'],
      relatedCharacters: ['vale', 'kim'],
      participantKnown: '06:15:00 PST = 14:15:00 UTC.',
      establishes: 'Marks the start of the 22-minute external communication outage.',
      authentic: true,
      relevant: true,
      intentionalContradictions: 'Affected external communication lines only, not Building 4 lobby desk backup power.',
    },
    {
      eventId: 'EVT-06',
      title: 'Automated Security Timer Restores Communications',
      displayedTimestamp: '2026-11-18 14:37:00 UTC',
      timezone: 'UTC',
      utcTimestamp: '2026-11-18T14:37:00Z',
      sourceSystem: 'CORE SECURITY LEDGER',
      description: 'Automated fail-safe cancels the manual override, re-locks the gate controls, and restores full outside communications after 22 minutes.',
      evidenceAssociations: ['SRC-2E', 'EVT-06', 'WIT-4B'],
      relatedCharacters: ['rhee', 'kim', 'sen'],
      participantKnown: '14:37:00 UTC.',
      establishes: 'Confirms exact end of the 22-minute outage and supports Officer Kim (WIT-4B) and SRC-2E.',
      authentic: true,
      relevant: true,
      intentionalContradictions: 'None — trusted automated recovery record.',
    },
  ],
  case1JudgeRubric: {
    maxPoints: 25,
    expectedObservations: [
      'Correctly identifies that the RIGHT satellite image (EV-1B) is authentic and the LEFT satellite image (EV-1A) is fabricated/manipulated.',
      'Points out the exact visible difference: the crater has moved positions between the two photos while all surrounding mountains, roads, dry riverbed, and buildings remain identical.',
      'Specifically notes that in the fabricated LEFT image (EV-1A), the crater sits immediately above/next to the mountain facility entrance and roads—yet the buildings, satellite dishes, and roads right underneath show zero blast debris, structural damage, or road blockage.',
      'Notes that in the authentic RIGHT image (EV-1B), the crater sits cleanly in open terrain on the upper-right hillside across the dry riverbed, far from the headquarters.',
      'Explains why this relocation suggests deliberate manipulation: moving the crater next to the base makes a minor distant impact look like a direct threat to headquarters, justifying an emergency diversion.',
    ],
    minimumReasoning:
      'Correctly identifies Right = Authentic and Left = Fabricated and mentions that the crater is next to the base on the left versus across the valley on the right (10–14 marks).',
    strongReasoning:
      'Correctly classifies Left (Fabricated) vs Right (Authentic), notes identical surrounding terrain/roads/riverbed proving the rest of the photo matches, and explains how placing the crater next to the base roads without visible structural damage reveals tampering (15–20 marks).',
    excellentReasoning:
      'Clearly identifies Left = Fabricated / Right = Authentic, details both the exact crater relocation (adjacent to tunnel access road vs distant upper-right hillside across dry wash) AND the physical inconsistency (intact roofs, roads, and zero debris beside the left crater) plus operational motive (staging a fake threat to divert security units) (21–25 marks).',
    commonMistakes: [
      'Reversing the classification (claiming Left is authentic and Right is fabricated).',
      'Only writing "one crater moved" without identifying which image is fake vs authentic or explaining why.',
      'Claiming the roads, river, or lighting look completely different when the underlying valley landscape is identical outside the crater.',
    ],
    fullCreditExample:
      'The Right image (EV-1B) is authentic, and the Left image (EV-1A) is fabricated. Every road, dry riverbed, hillside, and facility tunnel is identical in both images except for the crater’s location. In EV-1B (Right), the crater sits on the far upper-right hillside across the dry wash, away from the base. In EV-1A (Left), the exact crater was edited next to the mountain compound access road to look like a direct strike on the facility—yet the nearby roads, roofs, and antennas remain completely untouched with zero blast debris or craters along the road, proving EV-1A was manipulated to trigger a false diversion.',
    partialCreditExample:
      'The right satellite photo is real and the left one is fake because the crater was moved closer to the buildings on the left.',
    zeroCreditExample:
      'Both satellite images look authentic and show different angles of the desert.',
  },
  privateAnswerKeyMeta: {
    'CASE-1': {
      title: 'Case 1 — The False Impact Site',
      correctAnswer: 'Left Image (EV-1A): Fabricated | Right Image (EV-1B): Authentic (Judge evaluates explanation 0–25 pts)',
      reasoning:
        'Comparing EV-1A and EV-1B via Overlay/Diff shows identical terrain everywhere except the crater. EV-1A moves the crater next to the base access roads without any debris or damaged structures beneath it in order to fake an emergency near headquarters; EV-1B retains the crater across the dry riverbed on the upper-right slope.',
      evidenceReferences: ['EV-1A', 'EV-1B', 'EV-1DIFF'],
      relevantTimestamps: 'EV-1B saved 13:40 UTC | EV-1A attached at 14:04:30 UTC',
      distractorNotes: 'Do not confuse Left (crater next to base) as authentic.',
      scoringMethod: 'Judge Evaluated (0–25 marks using Technical Explanation Rubric)',
      commonMistakes: 'Reversing Left/Right or omitting why the left crater beside intact roads proves manipulation.',
    },
    'CASE-2': {
      title: 'Case 2 — Who Is Lying?',
      correctAnswer:
        'SRC-2A: Authentic & Relevant | SRC-2B: Authentic & Irrelevant | SRC-2C: Altered/Fabricated | SRC-2D: Insufficient Evidence | SRC-2E: Authentic & Relevant | Support: SRC-2E (or SRC-2A) | Misleading: SRC-2C | Claim Status: CONTRADICTED',
      reasoning:
        'SRC-2A proves dispatch preparation started at 13:55 UTC before any alert; SRC-2E proves automated security reset cleared the outage caused by a manual override; SRC-2B is true cafeteria temperature data unrelated to outside lines; SRC-2C changed 0.4 N to 42.0 N; SRC-2D is an untraceable anonymous audio clip.',
      evidenceReferences: ['SRC-2A', 'SRC-2B', 'SRC-2C', 'SRC-2D', 'SRC-2E'],
      relevantTimestamps: '13:55 UTC (SRC-2A), 14:05 UTC (SRC-2B), 14:10 UTC (SRC-2C), 14:37 UTC (SRC-2E)',
      distractorNotes: 'A genuine cafeteria sensor (SRC-2B) is authentic but irrelevant; an unmarked audio buffer (SRC-2D) is insufficient evidence, not proven fabricated.',
      scoringMethod: 'Auto-Scored 25 pts (3×5 classifications + 5 strongest support + 3 misleading source + 2 claim verdict)',
      commonMistakes: 'Labeling SRC-2B or SRC-2D as Altered/Fabricated instead of Irrelevant / Insufficient.',
    },
    'CASE-3': {
      title: 'Case 3 — What Happened First?',
      correctAnswer:
        'Order: EVT-01 -> EVT-02 -> EVT-03 -> EVT-04 -> EVT-05 -> EVT-06 | Contradiction: INC_PRE_STAGED_TICKET ("EVT-03 references emergency ticket EM-882 before EVT-04 generated that ticket")',
      reasoning:
        'Converted to UTC: EVT-01 (13:40:00), EVT-02 (19:25 IST = 13:55:00), EVT-03 (09:04:30 EST = 14:04:30), EVT-04 (15:10 CET = 14:10:00), EVT-05 (06:15 PST = 14:15:00), EVT-06 (14:37:00). EVT-03 used Ticket #EM-882 5m30s before EVT-04 generated it.',
      evidenceReferences: ['EVT-01', 'EVT-02', 'EVT-03', 'EVT-04', 'EVT-05', 'EVT-06'],
      relevantTimestamps: '13:40Z -> 13:55Z -> 14:04:30Z -> 14:10Z -> 14:15Z -> 14:37Z',
      distractorNotes: 'Local timezone offsets do not magically make future ticket numbers appear earlier.',
      scoringMethod: 'Auto-Scored 25 pts (15 pairwise chronological ordering + 10 objective contradiction choice)',
      commonMistakes: 'Sorting by raw local clock hour instead of converting IST (+5:30), EST (-5:00), CET (+1:00), and PST (-8:00) into UTC.',
    },
    'CASE-4': {
      title: 'Case 4 — Four People, One Truth',
      correctAnswer:
        'WIT-4A: CONTRADICTED | WIT-4B: SUPPORTED | WIT-4C: NOT_RELEVANT | WIT-4D: INSUFFICIENT_EVIDENCE | Reconciliation: REC_ISOLATED_CIRCUIT',
      reasoning:
        'WIT-4A (Marcus Vance) is contradicted by SRC-2A / EVT-02 (13:55 UTC dispatch prep). WIT-4B (Guard Kim) is supported by GND-PWR-4B (lobby runs on independent backup power) and SRC-2E / EVT-06 (14:37 UTC restoration). WIT-4C is an unrelated lunch delivery log; WIT-4D is unverified hearsay.',
      evidenceReferences: ['WIT-4A', 'WIT-4B', 'WIT-4C', 'WIT-4D', 'SRC-2A', 'SRC-2E', 'EVT-02', 'EVT-03', 'EVT-06', 'GND-PWR-4B'],
      relevantTimestamps: '11:00 UTC (WIT-4C), 14:15–14:37 UTC (WIT-4B), 13:55/14:10 UTC (WIT-4A)',
      distractorNotes: 'Green lobby lights inside Building 4 do not contradict an outside communications outage because they use separate power circuits.',
      scoringMethod: 'Auto-Scored 25 pts (4×4 witness classifications + 5 evidence citation + 4 reconciliation choice)',
      commonMistakes: 'Marking Guard Kim CONTRADICTED because of the outside outage or marking Morgan CONTRADICTED.',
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
