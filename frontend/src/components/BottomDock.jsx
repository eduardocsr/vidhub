import React from 'react';
import { Home, Search, Plus, Tv, Library } from 'lucide-react';

export default function BottomDock({ activeTab, onSelectTab, onOpenQuickAdd }) {
  return (
    <div className="bottom-dock-wrap">
      <nav className="bottom-dock" aria-label="Navegación principal">
        <button
          onClick={() => onSelectTab('home')}
          className={`dock-item ${activeTab === 'home' ? 'active' : ''}`}
        >
          <Home size={19} strokeWidth={activeTab === 'home' ? 2.4 : 1.9} />
          <span>Inicio</span>
        </button>

        <button
          onClick={() => onSelectTab('search')}
          className={`dock-item ${activeTab === 'search' ? 'active' : ''}`}
        >
          <Search size={19} strokeWidth={activeTab === 'search' ? 2.4 : 1.9} />
          <span>Buscar</span>
        </button>

        <button
          onClick={onOpenQuickAdd}
          className="dock-plus-btn"
          title="Acción rápida: pegar enlace o agregar canal"
          aria-label="Acción rápida"
        >
          <Plus size={24} strokeWidth={2.5} />
        </button>

        <button
          onClick={() => onSelectTab('channels')}
          className={`dock-item ${activeTab === 'channels' ? 'active' : ''}`}
        >
          <Tv size={19} strokeWidth={activeTab === 'channels' ? 2.4 : 1.9} />
          <span>Canales</span>
        </button>

        <button
          onClick={() => onSelectTab('library')}
          className={`dock-item ${activeTab === 'library' ? 'active' : ''}`}
        >
          <Library size={19} strokeWidth={activeTab === 'library' ? 2.4 : 1.9} />
          <span>Biblioteca</span>
        </button>
      </nav>
    </div>
  );
}
