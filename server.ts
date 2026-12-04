import express from 'express';
import dotenv from 'dotenv';
import path from 'path';
import { fileURLToPath } from 'url';
import { GoogleGenAI } from '@google/genai';

dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
const PORT = process.env.PORT || 3000;

app.use(express.json());

// Initialize Gemini SDK with User-Agent header
let ai: GoogleGenAI | null = null;
if (process.env.GEMINI_API_KEY && process.env.GEMINI_API_KEY !== 'MY_GEMINI_API_KEY') {
  ai = new GoogleGenAI({
    apiKey: process.env.GEMINI_API_KEY,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

// Simulated IoT State for Connected Pillbox (ESP32)
interface IotState {
  deviceId: string;
  connected: boolean;
  batteryLevel: number;
  wifiSignal: number;
  firmwareVersion: string;
  lastSync: string;
  totalCompartments: number;
  activeCompartments: number;
  lastDispensedTime: string | null;
  lastDispensedCompartment: number | null;
  opticalSensorDetected: boolean;
  lidOpen: boolean;
  tamperAlert: boolean;
  buzzerActive: boolean;
  ledActive: boolean;
}

const iotDeviceState: IotState = {
  deviceId: 'ESP32-DAWA-9842',
  connected: true,
  batteryLevel: 88,
  wifiSignal: -58, // dBm (good)
  firmwareVersion: 'v2.4.1-rc3',
  lastSync: new Date().toISOString(),
  totalCompartments: 28, // 7 days x 4 periods (Matin, Midi, Soir, Nuit)
  activeCompartments: 14,
  lastDispensedTime: new Date(Date.now() - 4 * 3600 * 1000).toISOString(),
  lastDispensedCompartment: 3,
  opticalSensorDetected: true,
  lidOpen: false,
  tamperAlert: false,
  buzzerActive: false,
  ledActive: false,
};

// IoT API Routes
app.get('/api/iot/status', (_req, res) => {
  iotDeviceState.lastSync = new Date().toISOString();
  res.json({
    success: true,
    device: iotDeviceState,
  });
});

app.post('/api/iot/dispense', (req, res) => {
  const { compartmentId, medicationName, timeSlot } = req.body;

  // Safety verification: Prevent dispensing if lid is already open or error
  if (!iotDeviceState.connected) {
    return res.status(400).json({
      success: false,
      message: 'Erreur : Pilulier intelligent déconnecté du réseau.',
    });
  }

  // Double dose prevention logic
  if (iotDeviceState.lastDispensedCompartment === compartmentId && 
      Date.now() - new Date(iotDeviceState.lastDispensedTime || 0).getTime() < 30 * 60 * 1000) {
    return res.status(409).json({
      success: false,
      message: 'Sécurité activée : Une dose a déjà été distribuée pour ce créneau il y a moins de 30 minutes.',
    });
  }

  iotDeviceState.lastDispensedCompartment = compartmentId;
  iotDeviceState.lastDispensedTime = new Date().toISOString();
  iotDeviceState.opticalSensorDetected = true;
  iotDeviceState.buzzerActive = true;
  iotDeviceState.ledActive = true;

  // Turn off buzzer/LED after 3 seconds
  setTimeout(() => {
    iotDeviceState.buzzerActive = false;
    iotDeviceState.ledActive = false;
  }, 3000);

  res.json({
    success: true,
    message: `Distribution du compartiment ${compartmentId} (${medicationName} - ${timeSlot}) effectuée avec succès.`,
    dispensedAt: iotDeviceState.lastDispensedTime,
    device: iotDeviceState,
  });
});

app.post('/api/iot/test-alarm', (req, res) => {
  const { action } = req.body; // 'ring' | 'led' | 'silence'
  if (action === 'silence') {
    iotDeviceState.buzzerActive = false;
    iotDeviceState.ledActive = false;
  } else {
    iotDeviceState.buzzerActive = true;
    iotDeviceState.ledActive = true;
    setTimeout(() => {
      iotDeviceState.buzzerActive = false;
      iotDeviceState.ledActive = false;
    }, 4000);
  }
  res.json({ success: true, buzzer: iotDeviceState.buzzerActive, led: iotDeviceState.ledActive });
});

// Gemini AI Assistant endpoint
app.post('/api/ai/chat', async (req, res) => {
  const { message, history = [], contextData } = req.body;

  if (!message || typeof message !== 'string') {
    return res.status(400).json({ error: 'Message requis' });
  }

  const systemInstruction = `
Tu es l'assistant bienveillant de DawaCare, une plateforme intelligente de gestion et de suivi des médicaments pour personnes âgées et leurs familles.
Slogan officiel de DawaCare : « Même à distance, veillez sur ceux que vous aimez. »

RÈGLES D'OR DE SÉCURITÉ MÉDICALE ET D'ÉTHIQUE (TRÈS STRICTES) :
1. Tu ne dois JAMAIS poser de diagnostic médical, ni recommander de modifier un dosage, ni remplacer un médecin ou un pharmacien.
2. Tu ne dois JAMAIS modifier ou prescrire une ordonnance.
3. En cas de doute, d'effet indésirable, ou de question sur un symptôme, conseille TOUJOURS avec calme et bienveillance de contacter le médecin traitant, le pharmacien ou le 15 (SAMU) en cas d'urgence vitale.
4. Tu as pour mission :
   - Expliquer comment fonctionne l'application DawaCare et le pilulier intelligent connecté (voyants, sonnerie, compartiments, boutons).
   - Aider la personne âgée ou son proche à retrouver les instructions enregistrées sur sa fiche médicament (ex: "À prendre au milieu du repas avec de l'eau").
   - Rappeler calmement les horaires prévus pour la journée.
   - Répondre aux questions courantes de manière rassurante, chaleureuse, empathique et avec des phrases simples et aérées adaptées aux aînés.
   - Utiliser des listes à puces courtes quand nécessaire.

Contexte actuel des médicaments du patient :
${JSON.stringify(contextData || {}, null, 2)}
`;

  if (!ai) {
    // Intelligent fallback if no API key is provided
    const lower = message.toLowerCase();
    let reply = "Bonjour ! Je suis l'assistant DawaCare. Je suis là pour vous accompagner au quotidien dans le suivi de vos médicaments et l'utilisation de votre pilulier intelligent.\n\nN'oubliez pas : pour toute question médicale ou modification de dosage, consultez toujours votre médecin ou pharmacien.";
    
    if (lower.includes('pilulier') || lower.includes('iot') || lower.includes('boite')) {
      reply = "Votre pilulier intelligent DawaCare clignote en vert doux et émet un bip discret lorsque c'est l'heure de votre traitement. Il vous suffit d'ouvrir le compartiment illuminé pour prendre votre dose. Les capteurs enregistrent automatiquement l'ouverture pour rassurer vos proches.";
    } else if (lower.includes('oubli') || lower.includes('retard')) {
      reply = "Si vous avez manqué l'heure d'une prise, ne prenez surtout pas de double dose sans l'avis préalable de votre médecin ou pharmacien. Vous pouvez cocher le statut dans votre calendrier DawaCare pour que votre famille en soit informée.";
    } else if (lower.includes('batterie') || lower.includes('recharge')) {
      reply = "La batterie de votre pilulier intelligent est actuellement à 88%, ce qui vous offre environ 12 jours d'autonomie. Vous pouvez le recharger facilement avec son câble magnétique USB fourni.";
    } else if (lower.includes('famille') || lower.includes('proche')) {
      reply = "Votre espace famille permet à vos proches (enfants, aidants) de voir que vous avez bien pris vos comprimés à l'heure, sans être intrusifs. S'ils constatent un retard, ils peuvent vous envoyer un mot doux ou un appel attentionné.";
    }

    return res.json({
      reply,
      isFallback: true,
    });
  }

  try {
    const formattedContents = [
      ...history.slice(-6).map((h: { sender: string; text: string }) => ({
        role: h.sender === 'user' ? 'user' : 'model',
        parts: [{ text: h.text }],
      })),
      {
        role: 'user',
        parts: [{ text: message }],
      },
    ];

    const generatePromise = ai.models.generateContent({
      model: 'gemini-3.8-flash',
      contents: formattedContents,
      config: {
        systemInstruction,
      },
    });

    const timeoutPromise = new Promise<{ text: string }>((_, reject) =>
      setTimeout(() => reject(new Error('Timeout Gemini')), 8000)
    );

    const response = (await Promise.race([generatePromise, timeoutPromise])) as any;
    const reply = response.text || "Je suis à votre disposition pour vous aider avec vos médicaments.";
    res.json({ reply, isFallback: false });
  } catch (error: any) {
    console.warn('Gemini request fallback triggered:', error?.message);
    const lower = message.toLowerCase();
    let reply = "Bonjour ! Je suis l'assistant DawaCare. Je suis à votre écoute pour vous accompagner au quotidien dans le suivi de vos médicaments et l'utilisation de votre pilulier intelligent.\n\nN'oubliez pas : pour toute question médicale ou modification de posologie, consultez toujours votre médecin traitant ou votre pharmacien.";
    
    if (lower.includes('pilulier') || lower.includes('iot') || lower.includes('boite')) {
      reply = "Votre pilulier connecté DawaCare émet un carillon doux et allume son voyant vert au moment précis de votre prise. Seul le compartiment programmé s'ouvre pour sécuriser votre traitement.";
    } else if (lower.includes('prochaine') || lower.includes('heure')) {
      reply = "Votre prochaine prise programmée est prévue ce soir à 19h30 pour la Metformine (compartiment n°4). N'hésitez pas à vérifier vos alertes sur votre tableau de bord.";
    }

    res.json({
      reply,
      isFallback: true,
    });
  }
});

// Configure Vite or Static Assets
async function startServer() {
  const isProd = process.env.NODE_ENV === 'production';

  if (!isProd) {
    const { createServer } = await import('vite');
    const vite = await createServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    app.use(express.static(path.resolve(__dirname, 'dist')));
    app.get('*', (_req, res) => {
      res.sendFile(path.resolve(__dirname, 'dist', 'index.html'));
    });
  }

  app.listen(Number(PORT), '0.0.0.0', () => {
    console.log(`DawaCare Server listening on port ${PORT}`);
  });
}

startServer();
