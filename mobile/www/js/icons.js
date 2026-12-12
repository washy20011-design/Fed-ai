// Shared neutral vector geometry, no icon font or remote assets.
export function iconMarkup(kind,{size=20,stroke=1.8}={}){
 const paths={search:'<circle cx="10.5" cy="10.5" r="6.5"/><path d="m15.5 15.5 5 5"/>',more:'<circle cx="12" cy="5" r="1"/><circle cx="12" cy="12" r="1"/><circle cx="12" cy="19" r="1"/>',settings:'<path d="m10 2 4 0 .5 2.5 1.5.6 2.1-1.4 2.8 2.8-1.4 2.1.6 1.5L22 10v4l-2.5.5-.6 1.5 1.4 2.1-2.8 2.8-2.1-1.4-1.5.6L14 22h-4l-.5-2.5-1.5-.6-2.1 1.4-2.8-2.8 1.4-2.1-.6-1.5L2 14v-4l2.5-.5.6-1.5-1.4-2.1 2.8-2.8 2.1 1.4 1.5-.6Z"/><circle cx="12" cy="12" r="3"/>',admin:'<path d="m12 3 8 8-3 3-8-8zM8 7l8 8M13 12l-8 8-2-2 8-8M12 21h10M14 18h6v3h-6z"/>'};
 return '<svg width="'+size+'" height="'+size+'" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="'+stroke+'" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">'+(paths[kind]||paths.settings)+'</svg>';
}
export function iconNode(kind,options){const host=document.createElement('span');host.innerHTML=iconMarkup(kind,options);return host.firstElementChild;}
