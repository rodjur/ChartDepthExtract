import { GoogleGenAI, Type, ThinkingLevel } from "@google/genai";

const getApiKey = () => {
  // Use VITE_ prefix for Vite-based external deployments (like Netlify)
  // Use process.env for AI Studio environment
  return (import.meta as any).env?.VITE_GEMINI_API_KEY || process.env.GEMINI_API_KEY || "";
};

const ai = new GoogleGenAI({ apiKey: getApiKey() });

export interface Sounding {
  depth: number;
  x: number; // percentage from left
  y: number; // percentage from top
  unit: string;
}

export interface AnalysisResult {
  soundings: Sounding[];
  summary: string;
}

export async function analyzeChart(base64Image: string, width: number, height: number, retries = 3, delay = 2000): Promise<AnalysisResult> {
  try {
    const response = await ai.models.generateContent({
      model: "gemini-3-flash-preview",
      contents: [
        {
          inlineData: {
            mimeType: "image/jpeg",
            data: base64Image.split(",")[1] || base64Image,
          },
        },
        {
          text: `You are a professional hydrographic chart digitizer. Your task is to extract EVERY SINGLE depth sounding from this nautical chart sector. You must be EXHAUSTIVE. Do not miss any numerical value that represents depth, even if it is very small, faint, or partially obscured.
        
        CRITICAL IDENTIFICATION RULES:
        1. DEPTH SOUNDINGS: Standalone numbers, often with a small subscript for decimals (e.g., 5₂ means 5.2). Usually in white space between contours.
        2. SMALL & FAINT NUMBERS: Pay extremely close attention to tiny or faint numbers. They are critical.
        3. IGNORE: Contour labels (numbers placed directly ON or ALONG a line), lights/buoys (e.g., FI(3)R.10s), bottom types (S, M, MS), and metadata.
        4. IGNORE WATERMARKS: Do not extract text from watermarks (e.g., "Navionics").
        
        SCANNING STRATEGY:
        - Multi-pass scan: First for obvious soundings, then a dedicated pass specifically for smaller/fainter ones.
        - COORDINATE PRECISION: Identify the EXACT geometric center of the number group. If there is a subscript, the center is the middle of the entire group (large digit + subscript).
        - NO DUPLICATES: Do not list the same sounding twice in your response.
        
        Provide JSON:
        - soundings: [{depth, unit, x, y}] (x, y are 0-1000 normalized coordinates)
        - summary: brief bathymetry summary.`,
        },
      ],
      config: {
        responseMimeType: "application/json",
        thinkingConfig: { thinkingLevel: ThinkingLevel.HIGH },
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            soundings: {
              type: Type.ARRAY,
              items: {
                type: Type.OBJECT,
                properties: {
                  depth: { type: Type.NUMBER },
                  x: { type: Type.NUMBER, description: "Normalized x coordinate (0-1000) at the center of the number" },
                  y: { type: Type.NUMBER, description: "Normalized y coordinate (0-1000) at the center of the number" },
                  unit: { type: Type.STRING },
                },
                required: ["depth", "x", "y", "unit"],
              },
            },
            summary: { type: Type.STRING },
          },
          required: ["soundings", "summary"],
        },
      },
    });

    return JSON.parse(response.text || "{}") as AnalysisResult;
  } catch (error: any) {
    // Check for rate limit error (429)
    if (error?.status === 429 || error?.message?.includes("429") || error?.message?.includes("RESOURCE_EXHAUSTED")) {
      if (retries > 0) {
        console.warn(`Rate limit hit. Retrying in ${delay}ms... (${retries} retries left)`);
        await new Promise(resolve => setTimeout(resolve, delay));
        return analyzeChart(base64Image, width, height, retries - 1, delay * 2);
      }
    }
    
    console.error("Failed to analyze chart data:", error);
    throw new Error("Failed to analyze chart data due to API limits or network error.");
  }
}
