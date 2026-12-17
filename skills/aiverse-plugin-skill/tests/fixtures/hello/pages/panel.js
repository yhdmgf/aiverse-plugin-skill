(async () => {
	const info = await aicode.app.info();
	document.getElementById("info").textContent = `${info.name} ${info.version}`;
})();
