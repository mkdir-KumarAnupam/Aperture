.PHONY: dev backend status stop doctor setup scraper scraper-bg scraper-stop scraper-status scraper-logs node node-bg node-backend node-stop node-status node-logs stack

dev:
	@node ./aperture

backend:
	@node ./aperture backend

status:
	@node ./aperture status

stop:
	@node ./aperture stop

doctor:
	@node ./aperture doctor

setup:
	@node ./aperture setup

scraper:
	@bash ./run-scraper.sh

scraper-bg:
	@bash ./run-scraper.sh --bg

scraper-stop:
	@bash ./run-scraper.sh stop

scraper-status:
	@bash ./run-scraper.sh status

scraper-logs:
	@bash ./run-scraper.sh logs

node:
	@bash ./run-node.sh

node-bg:
	@bash ./run-node.sh --bg

node-backend:
	@bash ./run-node.sh backend

node-stop:
	@bash ./run-node.sh stop

node-status:
	@bash ./run-node.sh status

node-logs:
	@bash ./run-node.sh logs

stack:
	@bash ./start.sh
