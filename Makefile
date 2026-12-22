###############################
# Common defaults/definitions #
###############################

# Checks two given strings for equality.
eq = $(if $(or $(1),$(2)),$(and $(findstring $(1),$(2)),\
                                $(findstring $(2),$(1))),1)




###########
# Aliases #
###########

down: docker.down

logs: docker.logs

up: docker.up




###################
# Docker commands #
###################

# Stop Docker Compose environment and remove all related containers.
#
# Usage:
#	make docker.down

docker.down:
	-docker compose down --rmi=local -v --remove-orphans


# Build and run the environment in the background: database, migrations,
# two application replicas and nginx on http://localhost:3000.
#
# Usage:
#	make docker.up [log=(no|yes)]

docker.up:
	docker compose up --build --detach
	@echo "Wallet GraphQL API: http://localhost:3000/graphql"
ifeq ($(log),yes)
	docker compose logs -f
endif


# Follow logs of the running environment.
#
# Usage:
#	make docker.logs

docker.logs:
	docker compose logs -f




##################
# .PHONY section #
##################

.PHONY: down logs up \
        docker.down docker.logs docker.up
