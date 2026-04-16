import React, { useState, useRef, useEffect } from "react";
import { motion, AnimatePresence } from "motion/react";
import { 
  Upload, 
  Search, 
  Map as MapIcon, 
  Table as TableIcon, 
  Info, 
  Loader2, 
  ChevronRight,
  Download,
  Maximize2,
  Layers,
  ZoomIn,
  ZoomOut,
  RotateCcw,
  Globe,
  FileText
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { ScrollArea } from "@/components/ui/scroll-area";
import { 
  Table, 
  TableBody, 
  TableCell, 
  TableHead, 
  TableHeader, 
  TableRow 
} from "@/components/ui/table";
import { analyzeChart, AnalysisResult, Sounding } from "./services/gemini";
import { cn } from "@/lib/utils";

interface WorldFileData {
  a: number;
  d: number;
  b: number;
  e: number;
  c: number;
  f: number;
}

export default function App() {
  const [image, setImage] = useState<string | null>(null);
  const [isAnalyzing, setIsAnalyzing] = useState(false);
  const [analysisProgress, setAnalysisProgress] = useState(0);
  const [analysisError, setAnalysisError] = useState<string | null>(null);
  const [result, setResult] = useState<AnalysisResult | null>(null);
  const [viewMode, setViewMode] = useState<"map" | "table">("map");
  const [hoveredSounding, setHoveredSounding] = useState<number | null>(null);
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [isDragging, setIsDragging] = useState(false);
  const [dragStart, setDragStart] = useState({ x: 0, y: 0 });
  const [isAborted, setIsAborted] = useState(false);
  const abortRef = useRef(false);
  const [worldFile, setWorldFile] = useState<WorldFileData | null>(null);
  const [worldFileName, setWorldFileName] = useState<string | null>(null);
  
  const fileInputRef = useRef<HTMLInputElement>(null);
  const worldFileInputRef = useRef<HTMLInputElement>(null);
  const imageRef = useRef<HTMLImageElement>(null);

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) {
      const reader = new FileReader();
      reader.onload = (event) => {
        setImage(event.target?.result as string);
        setResult(null);
        setZoom(1);
      };
      reader.readAsDataURL(file);
    }
  };

  const handleWorldFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) {
      setWorldFileName(file.name);
      const reader = new FileReader();
      reader.onload = (event) => {
        const content = event.target?.result as string;
        const lines = content.split(/\r?\n/).filter(line => line.trim() !== "");
        if (lines.length >= 6) {
          setWorldFile({
            a: parseFloat(lines[0]),
            d: parseFloat(lines[1]),
            b: parseFloat(lines[2]),
            e: parseFloat(lines[3]),
            c: parseFloat(lines[4]),
            f: parseFloat(lines[5]),
          });
        }
      };
      reader.readAsText(file);
    }
  };

  const getMapCoords = (pxX: number, pxY: number) => {
    if (!worldFile || !imageRef.current) return null;
    const img = imageRef.current;
    // pxX is percentage (0-100) from left edge
    // To map to Worldfile coordinates where (0,0) is the center of the top-left pixel:
    // A point at the left edge (0%) is at x = -0.5 pixels relative to the center of the first pixel.
    const x = (pxX / 100) * img.naturalWidth - 0.5;
    const y = (pxY / 100) * img.naturalHeight - 0.5;
    const mapX = worldFile.a * x + worldFile.b * y + worldFile.c;
    const mapY = worldFile.d * x + worldFile.e * y + worldFile.f;
    return { x: mapX, y: mapY };
  };

  const handleAnalyze = async () => {
    if (!image) return;
    setIsAnalyzing(true);
    setAnalysisProgress(0);
    setAnalysisError(null);
    setResult(null);
    setIsAborted(false);
    abortRef.current = false;

    try {
      const img = new Image();
      await new Promise((resolve, reject) => {
        img.onload = resolve;
        img.onerror = reject;
        img.src = image;
      });

      const { naturalWidth: w, naturalHeight: h } = img;
      
      const overlap = 0.20;
      const tiles = [
        // Row 1
        { x: 0, y: 0, w: w * (0.33 + overlap), h: h * (0.33 + overlap), label: "Top-Left" },
        { x: w * (0.33 - overlap/2), y: 0, w: w * (0.34 + overlap), h: h * (0.33 + overlap), label: "Top-Center" },
        { x: w * (0.66 - overlap), y: 0, w: w * (0.34 + overlap), h: h * (0.33 + overlap), label: "Top-Right" },
        // Row 2
        { x: 0, y: h * (0.33 - overlap/2), w: w * (0.33 + overlap), h: h * (0.34 + overlap), label: "Mid-Left" },
        { x: w * (0.33 - overlap/2), y: h * (0.33 - overlap/2), w: w * (0.34 + overlap), h: h * (0.34 + overlap), label: "Mid-Center" },
        { x: w * (0.66 - overlap), y: h * (0.33 - overlap/2), w: w * (0.34 + overlap), h: h * (0.34 + overlap), label: "Mid-Right" },
        // Row 3
        { x: 0, y: h * (0.66 - overlap), w: w * (0.33 + overlap), h: h * (0.34 + overlap), label: "Bottom-Left" },
        { x: w * (0.33 - overlap/2), y: h * (0.66 - overlap), w: w * (0.34 + overlap), h: h * (0.34 + overlap), label: "Bottom-Center" },
        { x: w * (0.66 - overlap), y: h * (0.66 - overlap), w: w * (0.34 + overlap), h: h * (0.34 + overlap), label: "Bottom-Right" },
      ];

      const allSoundings: Sounding[] = [];
      let combinedSummary = "";

      // Process tiles in batches to avoid hitting rate limits too hard
      const batchSize = 3;
      for (let i = 0; i < tiles.length; i += batchSize) {
        if (abortRef.current) break;

        const batch = tiles.slice(i, i + batchSize);
        const batchResults = await Promise.all(batch.map(async (tile) => {
          if (abortRef.current) return { soundings: [], summary: "" };
          const canvas = document.createElement("canvas");
          canvas.width = tile.w;
          canvas.height = tile.h;
          const ctx = canvas.getContext("2d");
          ctx?.drawImage(img, tile.x, tile.y, tile.w, tile.h, 0, 0, tile.w, tile.h);
          
          // Use JPEG for faster upload and processing
          const tileBase64 = canvas.toDataURL("image/jpeg", 0.95);

          const tileResult = await analyzeChart(tileBase64, tile.w, tile.h);
          if (abortRef.current) return { soundings: [], summary: "" };
          
          const mappedSoundings = tileResult.soundings.map(s => ({
            ...s,
            x: ((tile.x + (s.x / 1000) * tile.w) / w) * 100,
            y: ((tile.y + (s.y / 1000) * tile.h) / h) * 100
          }));

          setAnalysisProgress(prev => prev + (100 / tiles.length));
          return { 
            soundings: mappedSoundings, 
            summary: tileResult.summary ? `[${tile.label}]: ${tileResult.summary}\n` : "" 
          };
        }));

        batchResults.forEach(res => {
          allSoundings.push(...res.soundings);
          combinedSummary += res.summary;
        });
      }

      if (abortRef.current) return;

      const uniqueSoundings: Sounding[] = [];
      const strictSpatialThreshold = 0.8; // Always merge if this close (percentage)
      const relaxedSpatialThreshold = 1.5; // Merge if this close AND depth is similar
      const depthThreshold = 0.5; // More strict to avoid merging different soundings

      allSoundings.forEach(s => {
        const isDuplicate = uniqueSoundings.some(u => {
          const dist = Math.sqrt(Math.pow(u.x - s.x, 2) + Math.pow(u.y - s.y, 2));
          const depthDiff = Math.abs(u.depth - s.depth);
          
          // Case 1: Extremely close spatially - almost certainly the same label from overlapping tiles
          if (dist < strictSpatialThreshold) return true;
          
          // Case 2: Moderately close and similar depth - likely the same label
          if (dist < relaxedSpatialThreshold && depthDiff < depthThreshold) return true;
          
          return false;
        });
        
        if (!isDuplicate) {
          uniqueSoundings.push(s);
        }
      });

      setResult({
        soundings: uniqueSoundings,
        summary: combinedSummary || "Analysis complete across all sectors."
      });
    } catch (error: any) {
      if (abortRef.current) return;
      console.error(error);
      setAnalysisError(error.message || "An unexpected error occurred during analysis.");
    } finally {
      if (!abortRef.current) {
        setIsAnalyzing(false);
        setAnalysisProgress(100);
      }
    }
  };

  const downloadCSV = () => {
    if (!result) return;
    const hasCoords = !!worldFile && !!imageRef.current;
    const headers = ["Depth", "Unit", "X (%)", "Y (%)", ...(hasCoords ? ["Map X", "Map Y"] : [])];
    const rows = result.soundings.map(s => {
      const coords = getMapCoords(s.x, s.y);
      return [
        s.depth, 
        s.unit, 
        s.x, 
        s.y, 
        ...(coords ? [coords.x, coords.y] : [])
      ];
    });
    const csvContent = [headers, ...rows].map(e => e.join(",")).join("\n");
    const blob = new Blob([csvContent], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.setAttribute("href", url);
    link.setAttribute("download", "soundings.csv");
    link.click();
  };

  const handleZoomIn = () => setZoom(prev => Math.min(prev + 0.25, 4));
  const handleZoomOut = () => setZoom(prev => Math.max(prev - 0.25, 0.5));
  const handleResetZoom = () => {
    setZoom(1);
    setPan({ x: 0, y: 0 });
  };

  const handleCancel = () => {
    abortRef.current = true;
    setIsAborted(true);
    setIsAnalyzing(false);
    setAnalysisProgress(0);
    setAnalysisError("Analysis cancelled by user.");
  };

  const handleWheel = (e: React.WheelEvent) => {
    if (viewMode !== "map" || !image) return;
    e.preventDefault();
    const delta = e.deltaY > 0 ? -0.1 : 0.1;
    const newZoom = Math.min(Math.max(zoom + delta, 0.5), 5);
    setZoom(newZoom);
  };

  const handleMouseDown = (e: React.MouseEvent) => {
    if (viewMode !== "map" || !image) return;
    setIsDragging(true);
    setDragStart({ x: e.clientX - pan.x, y: e.clientY - pan.y });
  };

  const handleMouseMove = (e: React.MouseEvent) => {
    if (!isDragging) return;
    setPan({
      x: e.clientX - dragStart.x,
      y: e.clientY - dragStart.y
    });
  };

  const handleMouseUp = () => {
    setIsDragging(false);
  };

  return (
    <div className="min-h-screen bg-[#F5F5F0] text-[#141414] font-sans selection:bg-[#141414] selection:text-[#F5F5F0]">
      {/* Header */}
      <header className="border-b border-[#141414]/10 bg-white/80 backdrop-blur-md sticky top-0 z-50">
        <div className="max-w-7xl mx-auto px-6 h-16 flex items-center justify-between">
          <div className="flex items-center gap-3">
            <div className="w-8 h-8 bg-[#141414] rounded-lg flex items-center justify-center text-white">
              <Layers size={18} />
            </div>
            <div>
              <h1 className="font-bold tracking-tight text-lg">ChartDepth <span className="font-normal opacity-50">Extractor</span></h1>
            </div>
          </div>
          <div className="flex items-center gap-4">
            <Button variant="ghost" size="sm" className="text-xs uppercase tracking-widest font-semibold opacity-60 hover:opacity-100">
              Documentation
            </Button>
            <Button variant="ghost" size="sm" className="text-xs uppercase tracking-widest font-semibold opacity-60 hover:opacity-100">
              API
            </Button>
          </div>
        </div>
      </header>

      <main className="max-w-7xl mx-auto p-6 grid grid-cols-1 lg:grid-cols-12 gap-8">
        {/* Left Column: Controls & Upload */}
        <div className="lg:col-span-4 space-y-6">
          <Card className="border-[#141414]/10 shadow-sm overflow-hidden">
            <CardHeader className="bg-white border-b border-[#141414]/5">
              <CardTitle className="text-sm font-semibold uppercase tracking-wider flex items-center gap-2">
                <Upload size={16} />
                Source Chart
              </CardTitle>
              <CardDescription className="text-xs italic font-serif">
                Upload a raster navigation chart (PNG, JPG)
              </CardDescription>
            </CardHeader>
            <CardContent className="p-6 space-y-4">
              <div 
                onClick={() => fileInputRef.current?.click()}
                className={cn(
                  "border-2 border-dashed rounded-xl p-8 flex flex-col items-center justify-center gap-4 cursor-pointer transition-all",
                  image ? "border-green-500/30 bg-green-50/30" : "border-[#141414]/10 hover:border-[#141414]/30 hover:bg-[#141414]/5"
                )}
              >
                <input 
                  type="file" 
                  ref={fileInputRef} 
                  onChange={handleFileChange} 
                  className="hidden" 
                  accept="image/*"
                />
                <div className="w-12 h-12 rounded-full bg-white shadow-sm flex items-center justify-center border border-[#141414]/5">
                  <Upload size={20} className="text-[#141414]/60" />
                </div>
                <div className="text-center">
                  <p className="text-sm font-medium">Click to upload chart</p>
                  <p className="text-xs text-[#141414]/40 mt-1">or drag and drop</p>
                </div>
              </div>

              <div 
                onClick={() => worldFileInputRef.current?.click()}
                className={cn(
                  "border border-dashed rounded-lg p-4 flex items-center gap-4 cursor-pointer transition-all",
                  worldFile ? "border-blue-500/30 bg-blue-50/30" : "border-[#141414]/10 hover:border-[#141414]/30 hover:bg-[#141414]/5"
                )}
              >
                <input 
                  type="file" 
                  ref={worldFileInputRef} 
                  onChange={handleWorldFileChange} 
                  className="hidden" 
                  accept=".pgw,.jgw,.tfw,.wld"
                />
                <div className="w-8 h-8 rounded-full bg-white shadow-sm flex items-center justify-center border border-[#141414]/5">
                  <Globe size={14} className="text-[#141414]/60" />
                </div>
                <div className="flex-1 overflow-hidden">
                  <p className="text-xs font-medium truncate">{worldFileName || "Upload Worldfile (.pgw)"}</p>
                  <p className="text-[10px] text-[#141414]/40">Optional: For real-world coords</p>
                </div>
              </div>

              {worldFile && (
                <div className="p-4 rounded-xl bg-blue-50/50 border border-blue-200/50 space-y-3 animate-in fade-in slide-in-from-top-2">
                  <div className="flex items-center justify-between">
                    <h4 className="text-[10px] font-bold uppercase tracking-widest text-blue-600">Worldfile Data</h4>
                    <Badge variant="outline" className="text-[8px] bg-white border-blue-200 text-blue-600">ACTIVE</Badge>
                  </div>
                  <div className="grid grid-cols-2 gap-2 font-mono text-[10px]">
                    <div className="flex flex-col">
                      <span className="opacity-40">Scale X (A)</span>
                      <span className="font-bold">{worldFile.a.toFixed(8)}</span>
                    </div>
                    <div className="flex flex-col">
                      <span className="opacity-40">Scale Y (E)</span>
                      <span className="font-bold">{worldFile.e.toFixed(8)}</span>
                    </div>
                    <div className="flex flex-col">
                      <span className="opacity-40">Origin X (C)</span>
                      <span className="font-bold">{worldFile.c.toFixed(4)}</span>
                    </div>
                    <div className="flex flex-col">
                      <span className="opacity-40">Origin Y (F)</span>
                      <span className="font-bold">{worldFile.f.toFixed(4)}</span>
                    </div>
                  </div>
                  <div className="pt-2 border-t border-blue-200/30">
                    <p className="text-[9px] text-blue-600/60 italic">
                      Coordinates are calculated using the standard ESRI affine transformation.
                    </p>
                  </div>
                </div>
              )}

              <div className="flex gap-2">
                <Button 
                  onClick={handleAnalyze} 
                  disabled={!image || isAnalyzing}
                  className="flex-1 bg-[#141414] hover:bg-[#141414]/90 text-white h-11 rounded-xl transition-all active:scale-[0.98] relative overflow-hidden"
                >
                  {isAnalyzing ? (
                    <>
                      <div 
                        className="absolute inset-0 bg-green-500/20 transition-all duration-500" 
                        style={{ width: `${analysisProgress}%` }}
                      />
                      <Loader2 className="mr-2 h-4 w-4 animate-spin relative z-10" />
                      <span className="relative z-10">Analyzing Sectors ({Math.round(analysisProgress)}%)...</span>
                    </>
                  ) : (
                    <>
                      <Search className="mr-2 h-4 w-4" />
                      Extract Data
                    </>
                  )}
                </Button>
                {isAnalyzing && (
                  <Button 
                    onClick={handleCancel}
                    variant="outline"
                    className="h-11 rounded-xl border-red-200 text-red-600 hover:bg-red-50 px-4"
                  >
                    Cancel
                  </Button>
                )}
              </div>

              {analysisError && (
                <div className="p-3 rounded-lg bg-red-50 border border-red-200 text-red-600 text-xs flex items-start gap-2 animate-in fade-in slide-in-from-top-2">
                  <Info size={14} className="mt-0.5 shrink-0" />
                  <p>{analysisError}</p>
                </div>
              )}
            </CardContent>
          </Card>

          {result && (
            <motion.div
              initial={{ opacity: 0, y: 20 }}
              animate={{ opacity: 1, y: 0 }}
            >
              <Card className="border-[#141414]/10 shadow-sm">
                <CardHeader className="bg-white border-b border-[#141414]/5">
                  <CardTitle className="text-sm font-semibold uppercase tracking-wider flex items-center gap-2">
                    <Info size={16} />
                    Analysis Summary
                  </CardTitle>
                </CardHeader>
                <CardContent className="p-6">
                  <p className="text-sm leading-relaxed font-serif italic text-[#141414]/80">
                    "{result.summary}"
                  </p>
                  <div className="mt-6 pt-6 border-t border-[#141414]/5 flex items-center justify-between">
                    <div>
                      <p className="text-[10px] uppercase tracking-widest font-bold opacity-40">Total Soundings</p>
                      <p className="text-2xl font-mono font-medium">{result.soundings.length}</p>
                    </div>
                    <Button variant="outline" size="sm" onClick={downloadCSV} className="rounded-lg border-[#141414]/10">
                      <Download size={14} className="mr-2" />
                      Export CSV
                    </Button>
                  </div>
                </CardContent>
              </Card>
            </motion.div>
          )}

          <Card className="border-[#141414]/10 shadow-sm bg-[#141414] text-white overflow-hidden">
            <CardHeader className="border-b border-white/10">
              <CardTitle className="text-xs font-bold uppercase tracking-[0.2em] opacity-60">Technology</CardTitle>
            </CardHeader>
            <CardContent className="p-6 space-y-4">
              <div className="space-y-2">
                <h4 className="text-sm font-bold">AI-Powered Extraction</h4>
                <p className="text-xs opacity-60 leading-relaxed">
                  This tool uses Gemini 3 Flash Vision to perform high-precision OCR and spatial analysis on raster navigation charts. It identifies numerical soundings and maps them to relative coordinates.
                </p>
              </div>
              <div className="space-y-2">
                <h4 className="text-sm font-bold">Georeferencing</h4>
                <p className="text-xs opacity-60 leading-relaxed">
                  Upload a Worldfile (.pgw) to automatically transform image pixel coordinates into real-world map coordinates (UTM, WGS84, etc.).
                </p>
              </div>
            </CardContent>
          </Card>
        </div>

        {/* Right Column: Visualization */}
        <div className="lg:col-span-8 space-y-6">
          <Card className="border-[#141414]/10 shadow-sm min-h-[600px] flex flex-col">
            <CardHeader className="bg-white border-b border-[#141414]/5 flex flex-row items-center justify-between py-4">
              <div className="flex items-center gap-4">
                <Button 
                  variant={viewMode === "map" ? "default" : "ghost"} 
                  size="sm" 
                  onClick={() => setViewMode("map")}
                  className={cn(
                    "rounded-lg text-xs uppercase tracking-widest font-bold",
                    viewMode === "map" ? "bg-[#141414] text-white" : "opacity-60"
                  )}
                >
                  <MapIcon size={14} className="mr-2" />
                  Spatial View
                </Button>
                <Button 
                  variant={viewMode === "table" ? "default" : "ghost"} 
                  size="sm" 
                  onClick={() => setViewMode("table")}
                  className={cn(
                    "rounded-lg text-xs uppercase tracking-widest font-bold",
                    viewMode === "table" ? "bg-[#141414] text-white" : "opacity-60"
                  )}
                >
                  <TableIcon size={14} className="mr-2" />
                  Data Grid
                </Button>
              </div>
              <div className="flex items-center gap-2">
                {viewMode === "map" && image && (
                  <div className="flex items-center gap-1 border border-[#141414]/10 rounded-lg p-1 bg-white/50">
                    <Button variant="ghost" size="icon" className="h-7 w-7" onClick={handleZoomOut}>
                      <ZoomOut size={14} />
                    </Button>
                    <span className="text-[10px] font-mono font-bold w-12 text-center">{Math.round(zoom * 100)}%</span>
                    <Button variant="ghost" size="icon" className="h-7 w-7" onClick={handleZoomIn}>
                      <ZoomIn size={14} />
                    </Button>
                    <Button variant="ghost" size="icon" className="h-7 w-7" onClick={handleResetZoom}>
                      <RotateCcw size={14} />
                    </Button>
                  </div>
                )}
                <Badge variant="outline" className="font-mono text-[10px] border-[#141414]/10">
                  {image ? "IMAGE LOADED" : "NO SOURCE"}
                </Badge>
              </div>
            </CardHeader>
            <CardContent className="flex-1 p-0 relative overflow-hidden bg-[#E4E3E0]">
              <AnimatePresence mode="wait">
                {viewMode === "map" ? (
                  <motion.div 
                    key="map"
                    initial={{ opacity: 0 }}
                    animate={{ opacity: 1 }}
                    exit={{ opacity: 0 }}
                    onMouseDown={handleMouseDown}
                    onMouseMove={handleMouseMove}
                    onMouseUp={handleMouseUp}
                    onMouseLeave={handleMouseUp}
                    onWheel={handleWheel}
                    className={cn(
                      "w-full h-full flex items-center justify-center p-8 overflow-hidden",
                      image && "cursor-grab active:cursor-grabbing",
                      isDragging && "select-none"
                    )}
                  >
                    {!image ? (
                      <div className="text-center space-y-4 opacity-20">
                        <MapIcon size={64} className="mx-auto" />
                        <p className="font-serif italic">Waiting for chart source...</p>
                      </div>
                    ) : (
                      <div 
                        className={cn(
                          "relative inline-block shadow-2xl rounded-sm origin-center transition-transform duration-200 ease-out",
                          isDragging && "transition-none"
                        )}
                        style={{ transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom})` }}
                      >
                        <img 
                          ref={imageRef}
                          src={image} 
                          alt="Chart" 
                          draggable={false}
                          className="max-w-full max-h-[70vh] block pointer-events-none"
                        />
                        {/* Sounding Overlays */}
                        {result?.soundings.map((sounding, idx) => {
                          const mapCoords = getMapCoords(sounding.x, sounding.y);
                          return (
                            <motion.div
                              key={idx}
                              initial={{ scale: 0, opacity: 0 }}
                              animate={{ scale: 1, opacity: 1 }}
                              transition={{ delay: idx * 0.005 }}
                              style={{ 
                                left: `${sounding.x}%`, 
                                top: `${sounding.y}%` 
                              }}
                              className={cn(
                                "absolute -translate-x-1/2 -translate-y-1/2 group cursor-pointer z-10",
                                hoveredSounding === idx ? "z-20" : "z-10"
                              )}
                              onMouseEnter={() => setHoveredSounding(idx)}
                              onMouseLeave={() => setHoveredSounding(null)}
                            >
                              <div className={cn(
                                "w-6 h-6 rounded-full border flex items-center justify-center text-[10px] font-mono font-bold transition-all",
                                hoveredSounding === idx 
                                  ? "bg-[#141414] text-white border-[#141414] scale-125 shadow-lg" 
                                  : "bg-white/90 text-[#141414] border-[#141414]/20 shadow-sm"
                              )}
                              style={{ transform: `scale(${1/zoom})` }}
                              >
                                {sounding.depth}
                              </div>
                              
                              {/* Tooltip */}
                              <AnimatePresence>
                                {hoveredSounding === idx && (
                                  <motion.div
                                    initial={{ opacity: 0, y: 10 }}
                                    animate={{ opacity: 1, y: 0 }}
                                    exit={{ opacity: 0, y: 10 }}
                                    className="absolute bottom-full left-1/2 -translate-x-1/2 mb-2 bg-[#141414] text-white text-[10px] py-1 px-2 rounded whitespace-nowrap pointer-events-none shadow-xl"
                                    style={{ transform: `translateX(-50%) scale(${1/zoom})`, transformOrigin: 'bottom' }}
                                  >
                                    <div className="font-bold">{sounding.depth} {sounding.unit}</div>
                                    <div className="text-[8px] opacity-60 mt-0.5">Pixel: {sounding.x.toFixed(2)}%, {sounding.y.toFixed(2)}%</div>
                                    {mapCoords && (
                                      <div className="text-blue-400 font-mono text-[8px] mt-0.5 border-t border-white/10 pt-0.5">
                                        Map: {mapCoords.x.toFixed(6)}, {mapCoords.y.toFixed(6)}
                                      </div>
                                    )}
                                    <div className="absolute top-full left-1/2 -translate-x-1/2 border-4 border-transparent border-t-[#141414]" />
                                  </motion.div>
                                )}
                              </AnimatePresence>
                            </motion.div>
                          );
                        })}
                      </div>
                    )}
                  </motion.div>
                ) : (
                  <motion.div 
                    key="table"
                    initial={{ opacity: 0 }}
                    animate={{ opacity: 1 }}
                    exit={{ opacity: 0 }}
                    className="w-full h-full"
                  >
                    <ScrollArea className="h-[600px]">
                      <Table>
                        <TableHeader className="bg-white sticky top-0 z-10">
                          <TableRow className="hover:bg-transparent border-b border-[#141414]/10">
                            <TableHead className="w-[80px] font-serif italic text-[11px] uppercase tracking-widest opacity-50">ID</TableHead>
                            <TableHead className="font-serif italic text-[11px] uppercase tracking-widest opacity-50">Depth</TableHead>
                            <TableHead className="font-serif italic text-[11px] uppercase tracking-widest opacity-50">Unit</TableHead>
                            <TableHead className="font-serif italic text-[11px] uppercase tracking-widest opacity-50">Pixel (X, Y)</TableHead>
                            {worldFile && <TableHead className="font-serif italic text-[11px] uppercase tracking-widest opacity-50">Map (X, Y)</TableHead>}
                          </TableRow>
                        </TableHeader>
                        <TableBody>
                          {result?.soundings.map((sounding, idx) => {
                            const mapCoords = getMapCoords(sounding.x, sounding.y);
                            return (
                              <TableRow 
                                key={idx} 
                                className="group cursor-pointer hover:bg-[#141414] hover:text-white transition-colors border-b border-[#141414]/5"
                                onMouseEnter={() => setHoveredSounding(idx)}
                                onMouseLeave={() => setHoveredSounding(null)}
                              >
                                <TableCell className="font-mono text-xs opacity-40 group-hover:opacity-100">
                                  {String(idx + 1).padStart(3, "0")}
                                </TableCell>
                                <TableCell className="font-mono font-bold text-sm">
                                  {sounding.depth}
                                </TableCell>
                                <TableCell className="text-xs uppercase tracking-wider font-medium opacity-60 group-hover:opacity-100">
                                  {sounding.unit}
                                </TableCell>
                                <TableCell className="font-mono text-[10px] opacity-40 group-hover:opacity-100">
                                  {sounding.x.toFixed(1)}%, {sounding.y.toFixed(1)}%
                                </TableCell>
                                {worldFile && (
                                  <TableCell className="font-mono text-[10px] opacity-60 group-hover:opacity-100">
                                    {mapCoords ? `${mapCoords.x.toFixed(2)}, ${mapCoords.y.toFixed(2)}` : "N/A"}
                                  </TableCell>
                                )}
                              </TableRow>
                            );
                          }) || (
                            <TableRow>
                              <TableCell colSpan={worldFile ? 5 : 4} className="h-48 text-center font-serif italic opacity-30">
                                No data extracted yet
                              </TableCell>
                            </TableRow>
                          )}
                        </TableBody>
                      </Table>
                    </ScrollArea>
                  </motion.div>
                )}
              </AnimatePresence>
            </CardContent>
          </Card>
        </div>
      </main>

      {/* Footer */}
      <footer className="max-w-7xl mx-auto px-6 py-12 border-t border-[#141414]/5">
        <div className="flex flex-col md:flex-row items-center justify-between gap-6">
          <div className="flex items-center gap-2 opacity-40">
            <Layers size={14} />
            <p className="text-[10px] uppercase tracking-[0.2em] font-bold">ChartDepth AI v1.2.0</p>
          </div>
          <div className="flex items-center gap-8 text-[10px] uppercase tracking-widest font-bold opacity-40">
            <a href="#" className="hover:opacity-100 transition-opacity">Privacy</a>
            <a href="#" className="hover:opacity-100 transition-opacity">Terms</a>
            <a href="#" className="hover:opacity-100 transition-opacity">Contact</a>
          </div>
        </div>
      </footer>
    </div>
  );
}
