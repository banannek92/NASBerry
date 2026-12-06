import React, { useState, useEffect } from 'react';
import { HexColorPicker } from 'react-colorful';
import { X } from 'lucide-react';
import { useLanguage } from '../contexts/LanguageContext';

interface ColorPickerModalProps {
  isOpen: boolean;
  onClose: () => void;
  color: string; // hex color e.g. "40eb34"
  onChange: (color: string) => void;
}

// Vibrant colors better suited for RGB LEDs
const BASIC_COLORS = [
  '#ff0000', '#ff4000', '#ff8000', '#ffbf00', '#ffff00', '#bfff00',
  '#80ff00', '#40ff00', '#00ff00', '#00ff40', '#00ff80', '#00ffbf',
  '#00ffff', '#00bfff', '#0080ff', '#0040ff', '#0000ff', '#4000ff',
  '#8000ff', '#bf00ff', '#ff00ff', '#ff00bf', '#ff0080', '#ff0040'
];

export function ColorPickerModal({ isOpen, onClose, color, onChange }: ColorPickerModalProps) {
  const { t } = useLanguage();
  const [activeTab, setActiveTab] = useState<'grid' | 'palette' | 'rgb'>('grid');
  
  // Ensure color starts with #
  const hexColor = color.startsWith('#') ? color : `#${color}`;

  // Convert hex to rgb
  const hexToRgb = (hex: string) => {
    const result = /^#?([a-f\d]{2})([a-f\d]{2})([a-f\d]{2})$/i.exec(hex);
    return result ? {
      r: parseInt(result[1], 16),
      g: parseInt(result[2], 16),
      b: parseInt(result[3], 16)
    } : { r: 0, g: 0, b: 0 };
  };

  const rgbToHex = (r: number, g: number, b: number) => {
    return "#" + (1 << 24 | r << 16 | g << 8 | b).toString(16).slice(1);
  };

  const [rgb, setRgb] = useState(hexToRgb(hexColor));

  useEffect(() => {
    const newRgb = hexToRgb(hexColor);
    setRgb(newRgb);
  }, [hexColor]);

  const handleRgbChange = (component: 'r' | 'g' | 'b', value: number) => {
    // Ensure value is within 0-255
    const safeValue = isNaN(value) ? 0 : Math.max(0, Math.min(255, value));
    const newRgb = { ...rgb, [component]: safeValue };
    setRgb(newRgb);
    onChange(rgbToHex(newRgb.r, newRgb.g, newRgb.b).substring(1));
  };

  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/50 backdrop-blur-sm">
      <div className="bg-white dark:bg-slate-800 rounded-2xl shadow-xl w-full max-w-sm overflow-hidden flex flex-col">
        <div className="flex items-center justify-between p-4 border-b border-slate-100 dark:border-slate-700 shrink-0">
          <h3 className="text-lg font-bold text-slate-800 dark:text-slate-200">{t('colorPicker.title')}</h3>
          <button onClick={onClose} aria-label={t('common.close')} className="p-2 text-slate-400 hover:text-slate-600 dark:hover:text-slate-300 rounded-xl hover:bg-slate-100 dark:hover:bg-slate-700 transition-colors">
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="flex border-b border-slate-100 dark:border-slate-700 shrink-0">
          <button 
            className={`flex-1 py-3 text-xs font-bold uppercase tracking-wider ${activeTab === 'grid' ? 'text-blue-500 border-b-2 border-blue-500' : 'text-slate-500 hover:text-slate-700 dark:hover:text-slate-300'}`}
            onClick={() => setActiveTab('grid')}
          >
            {t('colorPicker.grid')}
          </button>
          <button 
            className={`flex-1 py-3 text-xs font-bold uppercase tracking-wider ${activeTab === 'palette' ? 'text-blue-500 border-b-2 border-blue-500' : 'text-slate-500 hover:text-slate-700 dark:hover:text-slate-300'}`}
            onClick={() => setActiveTab('palette')}
          >
            {t('colorPicker.palette')}
          </button>
          <button 
            className={`flex-1 py-3 text-xs font-bold uppercase tracking-wider ${activeTab === 'rgb' ? 'text-blue-500 border-b-2 border-blue-500' : 'text-slate-500 hover:text-slate-700 dark:hover:text-slate-300'}`}
            onClick={() => setActiveTab('rgb')}
          >
            {t('colorPicker.rgb')}
          </button>
        </div>

        {/* Fixed height container for content to prevent resizing */}
        <div className="p-6 h-[280px] overflow-y-auto">
          {activeTab === 'grid' && (
            <div className="grid grid-cols-6 gap-2 h-full content-start">
              {BASIC_COLORS.map(c => (
                <button
                  key={c}
                  className={`w-10 h-10 rounded-lg border-2 ${hexColor.toLowerCase() === c ? 'border-blue-500 scale-110' : 'border-transparent hover:scale-105'} transition-all shadow-sm`}
                  style={{ backgroundColor: c }}
                  onClick={() => onChange(c.substring(1))}
                />
              ))}
            </div>
          )}

          {activeTab === 'palette' && (
            <div className="flex justify-center items-center h-full">
              <HexColorPicker color={hexColor} onChange={(c) => onChange(c.substring(1))} />
            </div>
          )}

          {activeTab === 'rgb' && (
            <div className="space-y-5 h-full flex flex-col justify-center">
              <div className="flex items-center gap-4">
                <div className="w-12 h-12 rounded-xl border border-slate-200 dark:border-slate-700 shadow-sm shrink-0" style={{ backgroundColor: hexColor }} />
                <div className="flex-1 text-sm font-mono text-slate-500 dark:text-slate-400 uppercase">
                  {hexColor}
                </div>
              </div>

              <div className="space-y-4">
                <div className="flex items-center gap-3">
                  <span className="text-xs font-bold text-slate-500 w-4">R</span>
                  <input 
                    type="range" min="0" max="255" value={rgb.r} 
                    onChange={(e) => handleRgbChange('r', Number(e.target.value))}
                    className="flex-1 accent-red-500"
                  />
                  <input 
                    type="number" min="0" max="255" value={rgb.r}
                    onChange={(e) => handleRgbChange('r', parseInt(e.target.value, 10))}
                    className="w-16 px-2 py-1 bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-lg text-xs text-center font-mono"
                  />
                </div>
                
                <div className="flex items-center gap-3">
                  <span className="text-xs font-bold text-slate-500 w-4">G</span>
                  <input 
                    type="range" min="0" max="255" value={rgb.g} 
                    onChange={(e) => handleRgbChange('g', Number(e.target.value))}
                    className="flex-1 accent-green-500"
                  />
                  <input 
                    type="number" min="0" max="255" value={rgb.g}
                    onChange={(e) => handleRgbChange('g', parseInt(e.target.value, 10))}
                    className="w-16 px-2 py-1 bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-lg text-xs text-center font-mono"
                  />
                </div>
                
                <div className="flex items-center gap-3">
                  <span className="text-xs font-bold text-slate-500 w-4">B</span>
                  <input 
                    type="range" min="0" max="255" value={rgb.b} 
                    onChange={(e) => handleRgbChange('b', Number(e.target.value))}
                    className="flex-1 accent-blue-500"
                  />
                  <input 
                    type="number" min="0" max="255" value={rgb.b}
                    onChange={(e) => handleRgbChange('b', parseInt(e.target.value, 10))}
                    className="w-16 px-2 py-1 bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-lg text-xs text-center font-mono"
                  />
                </div>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
